import { ElementRef, Injectable, inject } from '@angular/core';
import { select, Selection } from 'd3-selection';
import { Line, Area } from 'd3-shape';
import { range } from 'd3-array';
import { ZoomBehavior, ZoomTransform, zoomIdentity } from 'd3-zoom';
// Side effect only: adds .transition() to d3-selection's Selection, which the entry animations use.
import 'd3-transition';
import { Subject } from 'rxjs';

/**
 * Lib
 */
import { PlaChartEffectsBuilder } from './effects.builders';
import { PcacLineAreaChartConfig, PcacLineAreaPlotChartConfigType, PcacPointGaugeConfig, PcacPointImageConfig, PcacPointRangeConfig } from '../../plot-line-area-chart.model';
import { PcacPlotChartConfig, PcacPointFanOutConfig } from '../../plot/plot.model';
import { PcacChart } from '../../../core/chart';
import { makeMarksAccessible, refreshTabStop } from '../../../core/marks';
import { PcacTooltipBuilder } from '../../../core/tooltip.builder';
import { PcacData } from '../../../core/chart.model';
import { PcacTooltipCoincident } from '../../../core/tooltip.directive';
import { PlaChartScalesBuilder, PlaChartScales, longestSeriesLength } from './scales.builder';
import { getXFormat } from '../x-format';
import { buildLineGenerator } from './line-generator.builder';
import { buildAreaGenerator } from './area-generator.builder';
import { buildZoomBehavior } from './zoom-behavior.builder';
import { hasValue } from './has-value';
import { drawRange, rangeExtent } from './point-range.builder';
import { drawPointGauges, gaugeExtent, hasGauge } from './point-gauge.builder';
import { drawBands, positionBands } from './bands.builder';
import { drawCornerLabels, drawReferenceLines, positionCornerLabels, positionReferenceLines, raiseLabels } from './reference-lines.builder';
import { PlaCoincidentGroup, PlaCoincidentPoint, PlaPoint, PlaPointOffset, fanOutOffsets, fanOutRadius, fanOutShift, findCoincidentGroups } from './fan-out.builder';

/** Half the theme's 2px line stroke: how far the lines/areas/fan-outs clip-path reaches past the plot. */
const PLOT_CLIP_ALLOWANCE = 1;

/**
 * Names for the dot's transitions. d3 lets only one transition *per name* run on an element: a
 * new one cancels the old. The enter rise (`cy`) keeps the default name; the hover grow/shrink
 * and the entry's size-in (`r`) each get their own, so hovering a dot while the chart is still
 * animating in no longer cancels its rise and strands it short of its value. Hover interrupts
 * the size-in explicitly instead, since both tween `r`.
 */
const DOT_GROW_TRANSITION = 'pcac-dot-grow';
/** A dot's resting radius when the config has no `pointRadius`. */
const DEFAULT_DOT_RADIUS = 4;
/**
 * The smallest a hovered dot gets, and the radius of the transparent hover target a smaller dot
 * (down to none at all, `pointRadius: 0`) is given so the pointer can still find it.
 */
const MIN_ACTIVE_DOT_RADIUS = 4;
/** The dot's outline (`.dot`'s 2px stroke in the theme), half of which lies outside its radius. */
const DOT_STROKE_WIDTH = 2;
/**
 * Whether a mouseover/mouseout on a point's group is the pointer moving between that point's own
 * children (its other end, `relatedTarget`, inside the group) rather than entering or leaving it.
 */
const isFromWithin = (group: Element, event: MouseEvent) =>
  event.relatedTarget instanceof Node && group.contains(event.relatedTarget);
/** A hovered dot's radius for a resting `radius`: 1.5x, at least `MIN_ACTIVE_DOT_RADIUS`. */
const hoveredDotRadius = (radius: number) => Math.max(radius * 1.5, MIN_ACTIVE_DOT_RADIUS);
const DOT_HOVER_TRANSITION = 'pcac-dot-hover';
/** See `revealAfterEntry`. */
const REVEAL_TRANSITION = 'pcac-reveal';

/** Each chart type's accessible name when its config gives no `ariaLabel`. */
const CHART_TYPE_LABELS: Record<PcacLineAreaPlotChartConfigType, string> = {
  [PcacLineAreaPlotChartConfigType.Line]: 'Line chart',
  [PcacLineAreaPlotChartConfigType.Area]: 'Area chart',
  [PcacLineAreaPlotChartConfigType.Plot]: 'Plot chart',
};

/**
 * Provided per-component (see PcacLineAreaChartComponent's `providers`), not root-scoped: this
 * builder extends PcacChart, which holds mutable per-chart-instance state (margin, width,
 * height, colors, svg). A root singleton would be shared and clobbered by every
 * <pcac-line-area-chart> rendered at once.
 */
@Injectable()
export class PlaChartBuilder extends PcacChart {
  private effectsBuilder = inject(PlaChartEffectsBuilder);
  /**
   * The scales as drawn: `baseScales` with the zoom this build started at (see `keptZoom`) applied.
   * A zoom gesture rescales from `baseScales`, never from these.
   */
  private scales!: PlaChartScales;
  /** The unzoomed scales, spanning the whole domain. */
  private baseScales!: PlaChartScales;
  /**
   * The zoom a rebuild picks up again, so a new config (a series toggled in the legend, live
   * data) or a resize doesn't throw away where the user had zoomed to. The pan is kept as a share
   * of the plot's size, which is what carries it across a resize: the same part of the domain
   * stays in view. `axes` is which axes were zoomable; a build where that differs starts unzoomed.
   */
  private keptZoom: { k: number; x: number; y: number; axes: string } | null = null;
  /** The zoom this build starts at, if any; applied to the zoom behavior once it's attached. */
  private startZoom: ZoomTransform | null = null;
  /** Set while `startZoom` is handed to the zoom behavior, whose resulting zoom event is skipped. */
  private restoringZoom = false;
  private lineGenerator!: Line<PcacData>;
  private areaGenerator!: Area<PcacData>;
  /** A dot's resting radius: the config's `pointRadius`, or `DEFAULT_DOT_RADIUS`. */
  private dotRadius = DEFAULT_DOT_RADIUS;
  /**
   * A hovered (or focused) dot's radius - 1.5x the resting one, at least `MIN_ACTIVE_DOT_RADIUS`.
   * The largest a dot gets, so it's what fan-out, gauge rings and the edge space make room for.
   */
  private hoverDotRadius = hoveredDotRadius(DEFAULT_DOT_RADIUS);
  /** This build's zoom behavior; `null` while zoom is off. */
  private zoomBehavior: ZoomBehavior<Element, unknown> | null = null;
  private dotClickedSource = new Subject<PcacData>();
  private config!: PcacLineAreaChartConfig;
  /**
   * Numbers this chart's clip-path ids (and, through `plotClipPathId`, its range gradients'),
   * which have to be unique in the whole page: `url(#id)` resolves to the first match in the
   * document, so a duplicate would clip one chart with another's rect. A per-instance counter
   * rather than the timestamp-plus-random stamp this used to be, which two charts rebuilding in
   * the same millisecond (every chart on a page reacts to a window resize at once) could share.
   */
  private static nextInstanceId = 0;
  private readonly instanceId = ++PlaChartBuilder.nextInstanceId;
  private clipPathId!: string;
  /**
   * A second clip-path for everything that isn't a point - lines, areas, fan-out anchors and
   * spokes: the plot area plus `PLOT_CLIP_ALLOWANCE`. These have no business past the axes; the
   * points' buffer below used to apply to them too, so a line chart with big point images had
   * its lines run on half an image past the axes once zoomed.
   */
  private plotClipPathId!: string;
  /**
   * How far the points' clip-path rect extends past the drawable [0, width] x [0, height] area on
   * every side, so a point sitting exactly on the domain's edge isn't cut in half. 10px clears a
   * dot at the default `pointRadius` (4, or 6 hovered, plus its outline); a larger `pointRadius`,
   * a point image or a gauge ring can be much bigger than that, so `reservePointSpace()` widens
   * this to half the largest mark on the chart
   * (and grows the margins to match, since the clip-path only matters up to the edge of the SVG).
   * The buffer is only there for points whose center is inside the plot; one whose center zoom
   * has carried past an edge is hidden outright (see `pointVisible`), rather than left showing up
   * to a whole half-mark beyond the axis.
   */
  private clipBuffer = 10;
  private pointImage!: PcacPointImageConfig;
  /**
   * Points that share a coordinate, found by `resolvePointLayout()`. `coincidentOf` looks a
   * point's group up for its tooltip and for its ring's shift (see `fanOutShift`); `fanOutOffsets`
   * only matters when `fanOut` is on (plot chart with `pointFanOut`) and is where each member sits
   * on its ring relative to the shared coordinate, before that shift.
   */
  private coincidentGroups: PlaCoincidentGroup[] = [];
  private coincidentOf = new Map<PcacData, PlaCoincidentGroup>();
  private fanOut: PcacPointFanOutConfig | null = null;
  private fanOutOffsets = new Map<PcacData, PlaPointOffset>();
  /** The `.point` group under the cursor, between its mouseover and mouseout (see `leavePoint`). */
  private hoveredPoint: SVGGElement | null = null;
  /** `config.pointRange` with its defaults applied, or `null` while ranges are off. */
  private pointRange: PcacPointRangeConfig | null = null;
  /** `pointGauge` with its defaults, or `null` while it's off. */
  private pointGauge: PcacPointGaugeConfig | null = null;
  /** Each drawn range's `.point-range` group, by its point, so hover can find the one to focus. */
  private rangeGroupOf = new Map<PcacData, SVGGElement>();
  /**
   * Whether this build has the hover crosshair: `enableEffects`, on a line or area chart. A plot
   * chart has no line for it to follow, so it gets none - its circles had nowhere to go and sat
   * stacked in the plot's top-left corner.
   */
  private effectsEnabled = false;
  dotClicked$ = this.dotClickedSource.asObservable();


  buildChart(chartElm: ElementRef, config: PcacLineAreaChartConfig, type: PcacLineAreaPlotChartConfigType): void {
    if (!config?.data?.length) {
      this.leavePoint();
      this.clearChart(chartElm);
      return;
    }

    // A rebuild throws the hovered point away with everything else, and a removed element gets
    // no mouseout, so its tooltip is closed here (see `leavePoint`).
    this.leavePoint();
    this.config = JSON.parse(JSON.stringify(config));
    this.startData = range(longestSeriesLength(this.config.data)).map((): PcacData => ({
      key: '',
      value: 0,
      hide: false,
      data: []
    }));

    // Before the axes and the layout: the marks' size feeds `autoTickSize`, and a ring widens what
    // fan-out and the edge space have to make room for.
    this.pointImage = { ...new PcacPointImageConfig(), ...this.config.pointImage };
    this.pointGauge = this.config.pointGauge ? { ...new PcacPointGaugeConfig(), ...this.config.pointGauge } : null;
    const pointRadius = this.config.pointRadius;
    this.dotRadius = typeof pointRadius === 'number' && Number.isFinite(pointRadius) && pointRadius >= 0
      ? pointRadius : DEFAULT_DOT_RADIUS;
    this.hoverDotRadius = hoveredDotRadius(this.dotRadius);
    // A hidden axis keeps 8px rather than 0 so a dot on the edge of the plot isn't clipped
    this.initializeAxisState(this.config, 'y', 8, this.largestMarkHalf());
    this.chartTypeLabel = CHART_TYPE_LABELS[type];
    this.resolvePointLayout(type);
    this.reservePointSpace();
    this.pointRange = this.config.pointRange ? { ...new PcacPointRangeConfig(), ...this.config.pointRange } : null;

    if (!this.initializeChartState(chartElm, this.config)) {
      return;
    }
    this.applyColorOverride(this.config.colorOverride);

    this.baseScales = new PlaChartScalesBuilder().build(this.xAxis, this.yAxis, this.config.data, this.width, this.height);
    this.startZoom = this.resumeZoom();
    this.scales = this.startZoom ? this.zoomedScales(this.startZoom) : this.baseScales;
    this.lineGenerator = buildLineGenerator(this.xAxis.format, this.scales);
    this.areaGenerator = buildAreaGenerator(this.xAxis.format, this.scales, this.height);

    if (this.zoomEnabled) {
      const behavior = buildZoomBehavior(this.width, this.height, (event) => {
        // Zoom moves the points, not the mouse: the hovered one slides out from under a still
        // cursor (or is hidden outright, see `pointDisplay`), and either way the browser never
        // sends it a mouseout - its tooltip would stay up, and its dot stay grown, until the
        // cursor happened to cross it again. So the hover is ended here, on every zoom event.
        // The build's own starting zoom, handed to the behavior: already drawn that way. And a
        // gesture begun on an earlier build - a drag still going when live data or a resize redrew
        // the chart, which d3-zoom carries on through listeners on the window - belongs to a
        // drawing that's gone: left to run, it moved this one and overwrote the kept zoom with its
        // own, and the next gesture snapped back.
        if (this.restoringZoom || behavior !== this.zoomBehavior) {
          return;
        }
        this.leavePoint();
        this.keepZoom(event.transform);

        const zoomedScales = this.zoomedScales(event.transform);
        const { x: newX, y: newY } = zoomedScales;

        // Update the zoomed axes, each with its grid: the grid hangs off the axis's ticks, so it
        // is redrawn against the rescaled scale and dropped back underneath everything (append
        // puts it on top).
        if (this.config.enableZoomX) {
          this.axisBuilder.drawXAxis(this.axisBuilderConfig(newX, newY, this.baseScales));
          this.svg.selectAll('.pcac-grid-vertical').remove();
          this.drawGrids(newX, newY, 'x');
        }
        if (this.config.enableZoomY) {
          this.axisBuilder.drawYAxis(this.axisBuilderConfig(newX, newY, this.baseScales));
          this.svg.selectAll('.pcac-grid-horizontal').remove();
          this.drawGrids(newX, newY, 'y');
        }
        this.svg.selectAll('.pcac-grid').lower();

        // Update lines/areas. Fresh generators against the rescaled scales, so they go through
        // the same getXFormat() as the dots below - positioning by bare index here (which this
        // used to do, and which also overwrote the original generators' x accessor for good) is
        // only right for the default DatasetLength format; a DateTime/Decimal chart's lines
        // drifted away from its dots as soon as it was zoomed.
        // Interrupted first: a zoom during the enter transition would otherwise have the rest of
        // that transition keep drawing the unzoomed shape over this one.
        const zoomedLine = buildLineGenerator(this.xAxis.format, zoomedScales);
        const zoomedArea = buildAreaGenerator(this.xAxis.format, zoomedScales, this.height);
        this.svg.selectAll<SVGPathElement, PcacData[]>('.line').interrupt().attr('d', (d: PcacData[]) => zoomedLine(d));
        this.svg.selectAll<SVGPathElement, PcacData[]>('.area').interrupt().attr('d', (d: PcacData[]) => zoomedArea(d));

        // Update dots / point images. Nested selectAll (not a flat svg.selectAll('.point')) so
        // that `i` is the point's index *within its own series* - the x format default
        // (DatasetLength) positions by index, and a flat selection would number every series'
        // points consecutively, shoving the second series' points off to the right on zoom.
        this.svg.selectAll('.dots').selectAll<SVGGElement, PcacData>('.point')
          .attr('transform', (d: PcacData, i: number) => this.pointTransform(d, i, zoomedScales))
          .attr('display', (d: PcacData, i: number) => this.pointDisplay(d, i, zoomedScales));
        // The chart's Tab stop may just have been zoomed out of the plot, and hidden.
        refreshTabStop(this.svg.node()?.ownerSVGElement ?? null);
        // A fan-out's anchor is positioned like the points it belongs to, so it moves the same way;
        // its spokes are re-aimed because the ring's shift back into the plot (`fanOutShift`)
        // depends on where the anchor now is.
        this.svg.selectAll<SVGGElement, PlaCoincidentGroup>('.fan-out')
          .attr('transform', (g: PlaCoincidentGroup) => this.fanOutTransform(g, zoomedScales))
          .selectAll<SVGLineElement, PlaCoincidentPoint>('.fan-out-spoke')
          .attr('x2', (member: PlaCoincidentPoint) => this.spokeEnd(member, zoomedScales).dx)
          .attr('y2', (member: PlaCoincidentPoint) => this.spokeEnd(member, zoomedScales).dy);

        // Reference lines and bands sit at data values, so they move with it; corner labels are
        // pinned to the frame and stay put, but one whose region of `split` has left its corner is
        // hidden.
        positionBands(this.svg, zoomedScales, this.xAxis.format, this.width, this.height);
        positionReferenceLines(this.svg, zoomedScales, this.xAxis.format, this.width, this.height);
        positionCornerLabels(this.svg, this.config.cornerLabels, zoomedScales, this.xAxis.format, this.width, this.height);

        // The hover crosshair positions and labels against the scales, so it takes the zoomed ones.
        if (this.effectsEnabled) {
          this.effectsBuilder.updateScales(newX, newY);
        }

        // Ranges are drawn in plot coordinates rather than hung off a translate, so every one is
        // redrawn against the zoomed scales.
        this.updatePointRanges(zoomedScales);

        // Redrawing an axis appends it at the end of the group, above the dots; put them back
        // on top so a point on the baseline isn't covered (see drawChart's draw order).
        this.svg.selectAll('.point-ranges').raise();
        this.svg.selectAll('.fan-outs').raise();
        this.svg.selectAll('.dots').raise();
        if (this.config.labelsOnTop) {
          raiseLabels(this.svg);
        }
      });
      this.zoomBehavior = behavior;
    } else {
      this.zoomBehavior = null;
    }

    this.drawChart(chartElm, this.config, type);
  }

  private drawChart(chartElm: ElementRef, config: PcacLineAreaChartConfig, type: PcacLineAreaPlotChartConfigType): void {
    this.buildContainer(chartElm);
    this.attachZoomBehavior();
    this.createReusableClipPath(); 

    this.axisBuilder.drawAxis(this.axisBuilderConfig(this.scales.x, this.scales.y, this.baseScales));

    this.drawGrids(this.scales.x, this.scales.y);

    // Over the grid, under the series: guides, not data. The bands under the lines and labels.
    drawBands(this.svg, config.bands, this.scales, this.xAxis.format, this.width, this.height, this.plotClipPathId);
    drawCornerLabels(this.svg, config.cornerLabels, this.scales, this.xAxis.format, this.width, this.height);
    drawReferenceLines(this.svg, config.referenceLines, this.scales, this.xAxis.format, this.width, this.height, this.plotClipPathId);

    this.drawLineArea(config, type);

    this.effectsEnabled = !!config.enableEffects && type !== PcacLineAreaPlotChartConfigType.Plot;
    if (this.effectsEnabled) {
      this.effectsBuilder.buildEffects({
        svg: this.svg,
        height: this.height,
        width: this.width,
        data: config.data,
        colors: this.colors,
        x: this.scales.x,
        y: this.scales.y,
        xFormat: this.xAxis.format,
        yFormat: this.yAxis.format,
        yTicks: this.yAxis.ticks,
        circleRadius: this.hoverDotRadius + 1,
      });
    }

    // Axes above the lines/areas (so an axis line isn't covered by a series sitting at x = 0),
    // but the dots above the axes: a point on the baseline or the y axis stays whole. Fan-out
    // spokes go between the two so they run underneath the points they lead to, and point
    // ranges under those.
    this.axisBuilder.raiseAxes(this.svg);
    this.drawPointRanges();
    this.drawFanOuts();
    this.drawDots(config);
    // Labels asked to stay readable go over all of it (see `labelsOnTop`).
    if (config.labelsOnTop) {
      raiseLabels(this.svg);
    }
    this.restoreTabStop(chartElm);
  }

  /**
   * Finds the points that share a coordinate and, on a plot chart with
   * `pointFanOut`, works out where to draw each of them instead. Coincidence is found from the
   * data (see `findCoincidentGroups`) so this can run before the scales exist. Line and area
   * charts still get the groups, for the tooltip's `coincident` list, but never an offset.
   */
  private resolvePointLayout(type: PcacLineAreaPlotChartConfigType): void {
    this.coincidentGroups = findCoincidentGroups(this.config.data, this.xAxis.format);
    this.coincidentOf = new Map(
      this.coincidentGroups.flatMap((group) => group.members.map((member) => [member.data, group] as const))
    );

    const fanOut = type === PcacLineAreaPlotChartConfigType.Plot
      ? (this.config as PcacPlotChartConfig).pointFanOut
      : undefined;
    if (!fanOut) {
      this.fanOut = null;
      this.fanOutOffsets = new Map();
      return;
    }
    this.fanOut = { ...new PcacPointFanOutConfig(), ...fanOut };
    // A group's members are kept apart by the size of what's drawn for them: the image box when
    // any member has an image, else a hovered dot (`hoverDotRadius`) - plus a gauge ring on both sides when
    // any member has one.
    const { maxWidth, maxHeight } = this.pointImage;
    const ring = (group: PlaCoincidentGroup) =>
      this.pointGauge && group.members.some((member) => hasGauge(member.data)) ? 2 * gaugeExtent(this.pointGauge) : 0;
    const markSize = (group: PlaCoincidentGroup) =>
      (group.members.some((member) => !!member.data.image) ? Math.max(maxWidth, maxHeight) : 2 * this.hoverDotRadius) + ring(group);
    const radius = (group: PlaCoincidentGroup) =>
      this.fanOut!.radius ?? fanOutRadius(group.members.length, markSize(group), this.fanOut!.gap);
    this.fanOutOffsets = fanOutOffsets(this.coincidentGroups, radius);
  }

  /**
   * Half the largest mark on the chart toward each axis, for `autoTickSize` and the edge space
   * (`reservePointSpace`): `x` its vertical half (what reaches down to the x axis), `y` its
   * horizontal half. Measured as drawn - a hovered dot (`hoverDotRadius`), an image's box, and
   * a gauge ring around either (circular, so the same both ways). Points in a hidden series
   * count, so toggling one in a legend doesn't move the axes; a gap (no value) draws nothing and
   * doesn't. Needs `pointImage` and `pointGauge` resolved.
   */
  private largestMarkHalf(): { x: number; y: number } {
    const { maxWidth, maxHeight } = this.pointImage;
    const half = { x: 0, y: 0 };
    for (const point of this.config.data.flatMap((series) => series.data ?? [])) {
      if (!hasValue(point)) {
        continue;
      }
      let x = point.image ? maxHeight / 2 : this.hoverDotRadius;
      let y = point.image ? maxWidth / 2 : this.hoverDotRadius;
      if (this.pointGauge && hasGauge(point)) {
        // The ring surrounds the mark's larger side - see `markRadius` in `drawDots`.
        const ring = (point.image ? Math.max(maxWidth, maxHeight) / 2 : this.hoverDotRadius) + gaugeExtent(this.pointGauge);
        x = Math.max(x, ring);
        y = Math.max(y, ring);
      }
      half.x = Math.max(half.x, x);
      half.y = Math.max(half.y, y);
    }
    return half;
  }

  /**
   * Makes room for the points at the edge of the domain: the clip-path buffer grows to half the
   * largest mark (`largestMarkHalf()` - an image box, a ring, or a hovered dot) so the `.dots`
   * group lets it through, and the margins grow to at least that same amount so the `<svg>`
   * doesn't cut off what the clip-path let through (a mark is centered on its point, so at the top
   * of the y domain half of it sits above the plot area - in `margin.top`, which is only 8px by
   * default). A ring is measured around the image box's larger side, as `drawDots` draws it, on
   * both axes; measured against the box's own side, a ringed wide image at the top of the domain
   * had the top of its ring cut off by the SVG. Half a mark is all a fan-out needs too: a
   * fanned-out ring is shifted back inside the plot area (`fanOutShift`), so no member's center
   * ever sits past the edge either. A dot counts at its hovered size plus its outline - at the
   * default `pointRadius` that fits the 10px buffer and every margin already, but a larger one
   * doesn't. Must run after `resolvePointLayout()` and between `initializeAxisState()` and
   * `initializeChartState()`, see `reserveEdgeSpace`.
   */
  private reservePointSpace(): void {
    const half = this.largestMarkHalf();
    // A hovered dot's outline reaches past its radius by half its width. Only here, not in
    // `largestMarkHalf()`, which also sizes `autoTickSize`: the tick marks reach the mark, while
    // the edge space has to hold all of it.
    const hasDots = this.config.data.some((series) => (series.data ?? []).some((p) => hasValue(p) && !p.image));
    const dotReach = hasDots ? this.hoverDotRadius + DOT_STROKE_WIDTH / 2 : 0;
    const halfWidth = Math.ceil(Math.max(half.y, dotReach));
    const halfHeight = Math.ceil(Math.max(half.x, dotReach));
    this.clipBuffer = Math.max(10, halfWidth, halfHeight);
    this.reserveEdgeSpace({ top: halfHeight, bottom: halfHeight, left: halfWidth, right: halfWidth });
  }

  private createReusableClipPath(): void {
    // The previous build's <defs> went with the rest of its drawing (see initializeChartState),
    // so the same ids are free again.
    this.clipPathId = `pcac-clip-${this.instanceId}`;
    this.plotClipPathId = `pcac-clip-plot-${this.instanceId}`;
    const defs = this.svg.append('defs');
    defs.append('clipPath')
      .attr('id', this.clipPathId)
      .append('rect')
      // Extend the clip-path past the drawable area on every side so a dot (or point image) at
      // the x-domain's min/max, or the top/bottom of the y range, isn't cut in half. See clipBuffer.
      .attr('x', -this.clipBuffer)
      .attr('y', -this.clipBuffer)
      .attr('width', this.width + this.clipBuffer * 2)
      .attr('height', this.height + this.clipBuffer * 2);
    // Lines, areas and the fan-out anchors and spokes get the plot area itself, give or take a
    // stroke: a line along the domain's max keeps its full width rather than being halved at
    // the edge, but nothing runs on into the points' buffer - a spoke to a member that zoom has
    // carried out of the plot (and hidden, see `pointVisible`) stops at the axis.
    defs.append('clipPath')
      .attr('id', this.plotClipPathId)
      .append('rect')
      .attr('x', -PLOT_CLIP_ALLOWANCE)
      .attr('y', -PLOT_CLIP_ALLOWANCE)
      .attr('width', this.width + PLOT_CLIP_ALLOWANCE * 2)
      .attr('height', this.height + PLOT_CLIP_ALLOWANCE * 2);
  }

  private get zoomEnabled(): boolean {
    return !!(this.config.enableZoomX || this.config.enableZoomY);
  }

  /** Which axes zoom, as `keptZoom.axes` records them. */
  private get zoomAxes(): string {
    return `${!!this.config.enableZoomX}${!!this.config.enableZoomY}`;
  }

  /**
   * `baseScales` under a zoom transform. A d3 zoom transform is always two-dimensional; only the
   * enabled axes follow it and the other keeps its original scale, so that component of the
   * gesture is simply ignored.
   */
  private zoomedScales(transform: ZoomTransform): PlaChartScales {
    return {
      x: this.config.enableZoomX ? transform.rescaleX(this.baseScales.x) : this.baseScales.x,
      y: this.config.enableZoomY ? transform.rescaleY(this.baseScales.y) : this.baseScales.y,
    };
  }

  /** Records a zoom for the next build to resume (see `keptZoom`). */
  private keepZoom(transform: ZoomTransform): void {
    this.keptZoom = {
      k: transform.k,
      x: transform.x / this.width,
      y: transform.y / this.height,
      axes: this.zoomAxes,
    };
  }

  /**
   * The zoom this build starts at: the kept one, fitted to this build's plot size, or `null` for
   * none - zoom off, the zoomable axes changed, or never zoomed. Forgets the kept zoom when it
   * can't be resumed, so turning zoom off and on again starts unzoomed.
   */
  private resumeZoom(): ZoomTransform | null {
    const kept = this.keptZoom;
    if (!kept || !this.zoomEnabled || kept.axes !== this.zoomAxes) {
      this.keptZoom = null;
      return null;
    }
    return zoomIdentity.translate(kept.x * this.width, kept.y * this.height).scale(kept.k);
  }

  private attachZoomBehavior(): void {
    const zoom = this.zoomBehavior;
    if (!this.zoomEnabled || !zoom) return;

    // A transparent rect so the empty plot area is a hit target too: a `<g>` has no area of its
    // own, so wheel/drag only reaches it through something painted. The rect is only ever that -
    // the behavior is attached once, to the group, and the rect's events bubble up to it. It used
    // to be `.call()`ed on both, and d3-zoom keeps its transform per element (`__zoom`): a wheel
    // over a point never passes through the rect (a sibling of the `.dots`, not an ancestor), so
    // only the group's transform advanced, and once the point had slid out from under the cursor
    // the next tick hit the rect - whose handler redrew from its own stale, near-identity
    // transform before the group's redrew from the real one, every tick, flickering the chart
    // between the two.
    //
    // d3's `ZoomBehavior<Element, unknown>` vs. our concretely-typed `Selection<SVGGElement, ...>`
    // is a known D3+TS typings friction point: `.call()` structurally compares nested generic Selection
    // methods (`.merge()`, `.select()`, ...) and those never line up across two different concrete element
    // types, even though a zoom behavior works on any element at runtime. Narrow, local `any` escape hatch.
    this.svg.insert('rect', ':first-child')
      .attr('width', this.width)
      .attr('height', this.height)
      .attr('fill', 'none')
      .attr('pointer-events', 'all');

    this.svg.call(zoom as any);

    // A resumed zoom is already drawn (`scales`); the behavior is told it too, so the next gesture
    // carries on from there rather than from the whole domain.
    if (this.startZoom) {
      this.restoringZoom = true;
      this.svg.call(zoom.transform as any, this.startZoom);
      this.restoringZoom = false;
    }
  }

  private drawLineArea(config: PcacLineAreaChartConfig, type: PcacLineAreaPlotChartConfigType): void {
    for (let i = 0; i < config.data.length; i++) {
      if (type === PcacLineAreaPlotChartConfigType.Area) {
        this.drawArea(config.data[i].data, i, config.data[i].hide);
      } else if (type === PcacLineAreaPlotChartConfigType.Line) {
        this.drawLine(config.data[i].data, i, config.data[i].hide, config.data[i].dashed);
      }
    }
  }

  private drawLine(lineData: PcacData[], index: number, hide = false, dashed = false): void {
    this.svg.append('g')
      .attr('class', 'lines')
      .attr('clip-path', `url(#${this.plotClipPathId})`)
      .append('path')
      .datum(lineData)
      .attr('class', 'line')
      // Set up front rather than on the transition, so a zoom interrupting it (see the zoom
      // handler) doesn't leave the line uncolored, or a hidden one showing.
      .attr('stroke', this.colors[index])
      .attr('stroke-dasharray', dashed ? '6 4' : null)
      .attr('fill', 'none')
      .attr('style', hide ? 'display: none' : null)
      .attr('d', this.lineGenerator(this.startData))
      .transition()
      .duration(this.transitionService.getTransitionDuration())
      .attr('d', this.lineGenerator);
  }

  private drawArea(lineData: PcacData[], index: number, hide = false) {
    this.svg.append('g')
      .attr('class', 'areas')
      .attr('clip-path', `url(#${this.plotClipPathId})`)
      .append('path')
      .datum(lineData)
      .attr('class', 'area')
      // Same `hide` handling as drawLine()/drawDots(); the area used to ignore it and paint
      // a hidden series' fill anyway.
      .style('display', () => hide ? 'none' : null)
      .style('opacity', 0.5)
      .style('fill', () => {
        return this.colors[index];
      })
      .attr('d', this.areaGenerator(this.startData))
      .transition()
      .duration(this.transitionService.getTransitionDuration())
      .attr('d', this.areaGenerator);
  }

  /**
   * Draws one `<g class="point-ranges">` holding a group per series and, inside it, a
   * `<g class="point-range">` per point that has a `range` - only while `pointRange` is on. Clipped
   * to the plot area and deaf to the pointer, so it never gets in the way of hover or zoom. When
   * each range shows is entirely the theme's business, driven by classes: `pcac-range-<show>` on
   * the outer group sets the resting opacity, and hover (`focusPointRange`) marks the hovered
   * point's range `is-focused` and the outer group `has-focus`. The colors are custom properties
   * - the series' own on its group, `color` (when set) on the outer one, which wins - see
   * plot-line-area-chart.component.scss.
   */
  private drawPointRanges(): void {
    this.rangeGroupOf = new Map();
    if (!this.pointRange) {
      return;
    }
    const { show, faintOpacity, color } = this.pointRange;
    const layer = this.svg.append('g')
      .attr('class', `point-ranges pcac-range-${show}`)
      .attr('clip-path', `url(#${this.plotClipPathId})`)
      .attr('pointer-events', 'none')
      .style('--pcac-point-range-color', () => color ?? null)
      .style('--pcac-point-range-faint-opacity', () => faintOpacity);

    this.config.data.forEach((series, seriesIndex) => {
      const seriesGroup = layer.append('g')
        .attr('class', 'point-range-series')
        .style('--pcac-point-range-series-color', () => this.colors[seriesIndex])
        .style('display', () => series.hide ? 'none' : null);
      series.data.forEach((point) => {
        // A point with no value draws no dot (see `pointDisplay`), so it draws no range either -
        // one would stand around a coordinate with nothing on it (on the baseline, for `''`).
        if (point.range && hasValue(point)) {
          this.rangeGroupOf.set(point, seriesGroup.append('g').attr('class', 'point-range').node()!);
        }
      });
    });
    this.updatePointRanges(this.scales);
    this.revealAfterEntry(layer);
  }

  /**
   * Draws every range against `scales`, around its point's true coordinate - a fanned-out point's
   * range stays on the anchor, not on the ring. A range with nothing placeable is left empty.
   */
  private updatePointRanges(scales: PlaChartScales): void {
    if (!this.pointRange) {
      return;
    }
    const style = this.pointRange.style;
    this.config.data.forEach((series, seriesIndex) => {
      series.data.forEach((point, index) => {
        const node = this.rangeGroupOf.get(point);
        if (!node) {
          return;
        }
        const group = select(node);
        const { x, y } = this.pointPosition(point, index, scales);
        const extent = rangeExtent(point, x, y, this.xAxis.format, scales);
        if (!extent) {
          group.selectAll('*').remove();
          return;
        }
        drawRange(group, extent, style, `${this.plotClipPathId}-range-${seriesIndex}-${index}`);
      });
    });
  }

  /** Brings `d`'s range forward (see `drawPointRanges`), or with `null` puts every range back to rest. */
  private focusPointRange(d: PcacData | null): void {
    if (!this.pointRange || !this.svg) {
      return;
    }
    this.svg.selectAll('.point-range.is-focused').classed('is-focused', false);
    const node = d ? this.rangeGroupOf.get(d) : undefined;
    if (node) {
      select(node).classed('is-focused', true);
    }
    this.svg.select('.point-ranges').classed('has-focus', !!node);
  }

  /**
   * Draws one `<g class="fan-outs">` holding a `<g class="fan-out">` per group of coincident
   * points: a spoke from the shared coordinate to where each member is drawn, and an anchor dot
   * on the coordinate itself. Only when the fan-out is on and asks for anchors. The group sits on
   * the true coordinate (unlike a point group, which also carries its ring's shift - see
   * `pointTransform`), so zoom moves it the same way and everything inside is relative to the
   * coordinate; each spoke ends where its member is actually drawn, ring offset plus shift. It
   * fades in over the points' own entry transition. `spokeColor` / `anchorColor` go on the outer
   * group as custom properties for the theme's `.fan-out-spoke` / `.fan-out-anchor` rules (see
   * the axis builder's `applyColors`).
   */
  private drawFanOuts(): void {
    if (!this.fanOut?.showAnchor || this.coincidentGroups.length === 0) {
      return;
    }
    const { spokeColor, anchorColor } = this.fanOut;
    const groups = this.svg.append('g')
      .attr('class', 'fan-outs')
      .attr('clip-path', `url(#${this.plotClipPathId})`)
      .style('--pcac-fan-out-spoke-color', () => spokeColor ?? null)
      .style('--pcac-fan-out-anchor-color', () => anchorColor ?? null)
      .selectAll('.fan-out')
      .data(this.coincidentGroups)
      .enter().append('g')
      .attr('class', 'fan-out')
      .attr('transform', (group: PlaCoincidentGroup) => this.fanOutTransform(group, this.scales));

    groups.selectAll('.fan-out-spoke')
      .data((group: PlaCoincidentGroup) => group.members)
      .enter().append('line')
      .attr('class', 'fan-out-spoke')
      .attr('x1', 0)
      .attr('y1', 0)
      .attr('x2', (member: PlaCoincidentPoint) => this.spokeEnd(member, this.scales).dx)
      .attr('y2', (member: PlaCoincidentPoint) => this.spokeEnd(member, this.scales).dy);

    groups.append('circle')
      .attr('class', 'fan-out-anchor')
      .attr('r', 3);

    this.revealAfterEntry(groups);
  }

  /**
   * Keeps `selection` hidden while the points rise in from the baseline, then fades it in. For
   * the guides drawn around the points (fan-out spokes and anchors, point ranges): they're drawn
   * where the points end up, so showing them during the rise has them pointing at empty space.
   * Its own transition name so that nothing else animating the same element cancels it.
   */
  private revealAfterEntry(selection: Selection<any, any, any, any>): void {
    const duration = this.transitionService.getTransitionDuration();
    selection.attr('opacity', 0)
      .transition(REVEAL_TRANSITION)
      .delay(duration)
      .duration(duration / 3)
      .attr('opacity', 1);
  }

  /**
   * Draws one `<g class="dots">` per series holding a `<g class="point">` per data point. The
   * point group carries the position (as a translate) so that zoom, on either axis, only has to
   * touch that one attribute regardless of what's inside; the child is either the regular
   * `<circle class="dot">` or, when the point has a `PcacData.image`, an `<image class="dot-image">`
   * in its place, and sits at the group's origin. Both animate in from the baseline the same way
   * - the start is the baseline expressed relative to the point, since the group is already on
   * the point - and the tooltip / click handlers sit on the group so they behave identically for
   * either. A fanned-out point's ring offset is applied to the child, inside the group, so it too
   * is untouched by zoom; only its ring's shift back into the plot area, which depends on where
   * the coordinate is, rides along in the group's translate (see `pointTransform`).
   */
  private drawDots(config: PcacLineAreaChartConfig): void {
    const self = this;
    const duration = this.transitionService.getTransitionDuration();
    const { maxWidth, maxHeight } = this.pointImage;
    const rise = (d: PcacData) => this.scales.y(0) - this.scales.y(d.value as number);

    for (let index = 0; index < config.data.length; index++) {
      const series = config.data[index];
      const points = this.svg.append('g')
        .attr('class', 'dots')
        .attr('clip-path', `url(#${this.clipPathId})`)
        .attr('style', series.hide ? 'display: none' : null)
        // After `style`, which replaces the whole attribute.
        .style('--pcac-point-gauge-color', () => this.pointGauge?.color ?? null)
        .style('--pcac-point-gauge-track-color', () => this.pointGauge?.trackColor ?? null)
        .selectAll('.point')
        .data(series.data)
        .enter().append('g')
        .attr('class', 'point')
        .attr('transform', (d: PcacData, i: number) => this.pointTransform(d, i, this.scales))
        .attr('display', (d: PcacData, i: number) => this.pointDisplay(d, i, this.scales))
        // mouseover/mouseout bubble from the point's children, and a point can have several (its
        // dot over a `.dot-hit` target, a gauge ring): moving between them is still the same hover,
        // so only the pointer arriving from or leaving for outside the point counts. Otherwise
        // crossing from the hover target onto the dot growing over it ended the hover and
        // restarted it - tooltip (and a custom template's view) torn down and rebuilt, the dot
        // shrinking and growing again.
        .on('mouseover', function (this: SVGGElement, event: MouseEvent, d: PcacData) {
          if (!isFromWithin(this, event)) {
            self.enterPoint(this, d, series, index);
          }
        })
        .on('mouseout', function (this: SVGGElement, event: MouseEvent) {
          if (!isFromWithin(this, event)) {
            self.leavePoint();
          }
        })
        .on('click', (_event: MouseEvent, d: PcacData) => {
          this.dotClickedSource.next(d);
        });
      makeMarksAccessible(points, {
        label: (d) => this.markLabel(d, { parent: series, valueFormat: this.yAxis.format, keyFormat: this.xAxis.format })
          + this.gaugeLabel(d),
        activate: (d) => this.dotClickedSource.next(d),
        focus: (point, d) => {
          this.enterPoint(point, d, series, index);
          if (this.tooltipTemplate()) {
            point.setAttribute('aria-describedby', PcacTooltipBuilder.ID);
          }
        },
        blur: (point) => {
          this.leavePoint();
          point.removeAttribute('aria-describedby');
        },
      });

      // A point with no value keeps its (hidden, see `pointDisplay`) group, so the others keep their
      // index, but draws no mark: it has nowhere to rise to, and each would be placed at NaN.
      const plotted = points.filter((d: PcacData) => hasValue(d));

      // A dot too small to point at (or not drawn at all, `pointRadius: 0`) gets a transparent
      // target of the smallest hovered size underneath it, so the pointer can still find the point.
      if (this.dotRadius < MIN_ACTIVE_DOT_RADIUS) {
        plotted.filter((d: PcacData) => !d.image)
          .append('circle')
          .attr('class', 'dot-hit')
          .attr('cx', (d: PcacData) => this.offsetOf(d).dx)
          .attr('cy', (d: PcacData) => this.offsetOf(d).dy)
          .attr('r', MIN_ACTIVE_DOT_RADIUS)
          .attr('fill', 'transparent');
      }

      plotted.filter((d: PcacData) => !d.image)
        .append('circle')
        .attr('class', 'dot')
        // A point's own color, flagging it among the rest, or its series'
        .attr('stroke', (d: PcacData) => d.color ?? this.colors[index])
        .attr('cx', (d: PcacData) => this.offsetOf(d).dx)
        .attr('cy', rise)
        .attr('fill', '#fff')
        .call((dots) => dots.transition()
          .duration(duration)
          .attr('cy', (d: PcacData) => this.offsetOf(d).dy))
        .transition(DOT_GROW_TRANSITION)
        .duration(duration)
        .attr('r', this.dotRadius);

      // `preserveAspectRatio="xMidYMid meet"` is what does the "resize to fit" - the image is
      // scaled uniformly to fit inside the maxWidth x maxHeight box and centered within it, so
      // a non-square image still lands centered on the point. x/y offset by half the box so the
      // box (not its top-left corner) is centered on the point group's origin, matching where a
      // dot sits.
      plotted.filter((d: PcacData) => !!d.image)
        .append('image')
        .attr('class', 'dot-image')
        .attr('href', (d: PcacData) => d.image as string)
        .attr('width', maxWidth)
        .attr('height', maxHeight)
        .attr('preserveAspectRatio', 'xMidYMid meet')
        .attr('x', (d: PcacData) => -maxWidth / 2 + this.offsetOf(d).dx)
        .attr('y', (d: PcacData) => rise(d) - maxHeight / 2)
        .transition()
        .duration(duration)
        .attr('y', (d: PcacData) => -maxHeight / 2 + this.offsetOf(d).dy);

      // Gauge rings around the image box or the dot, rising in with the mark they surround.
      if (this.pointGauge) {
        const markRadius = (d: PcacData) => d.image ? Math.max(maxWidth, maxHeight) / 2 : this.hoverDotRadius;
        drawPointGauges(plotted, this.pointGauge, markRadius)
          .style('--pcac-point-gauge-series-color', () => this.colors[index])
          .attr('transform', (d: PcacData) => `translate(${this.offsetOf(d).dx}, ${rise(d)})`)
          .transition()
          .duration(duration)
          // Tweened as a number rather than `.attr('transform', ...)`: d3's transform interpolation
          // parses through SVG DOM APIs (`transform.baseVal`) that not every environment has.
          .attrTween('transform', (d: PcacData) => {
            const { dx, dy } = this.offsetOf(d);
            const from = rise(d);
            return (t: number) => `translate(${dx}, ${from + (dy - from) * t})`;
          });
      }
    }
  }

  /**
   * The end of a point's screen reader name for its gauge - ", PSA 0.018" - when `pointGauge` has a
   * `name` and the point a `gauge`; otherwise nothing, the ring being only visual.
   */
  private gaugeLabel(d: PcacData): string {
    return this.pointGauge?.name && hasGauge(d) ? `, ${this.pointGauge.name} ${d.gauge}` : '';
  }

  /**
   * Starts a hover on a point - its tooltip, beside it; its range brought forward; its dot grown -
   * for the pointer and keyboard focus alike (see makeMarksAccessible). Ended by `leavePoint`.
   */
  private enterPoint(point: SVGGElement, d: PcacData, series: PcacData, index: number): void {
    const duration = this.transitionService.getTransitionDuration();
    this.hoveredPoint = point;
    this.focusPointRange(d);
    // `d` is the very element bound from `series.data`, so identity lookup is exact.
    this.showTooltip(null, d, {
      index: series.data.indexOf(d),
      parent: series,
      parentIndex: index,
      coincident: this.coincidentWith(d),
      valueFormat: this.yAxis.format,
      keyFormat: this.xAxis.format,
      // The mark itself rather than the group, so the tooltip clears what's drawn - the hover
      // target where there is one (it comes first): a dot smaller than it, or `pointRadius: 0`'s
      // undrawn one, would place the tooltip from an empty box.
      anchor: select(point).select('.dot-hit, .dot, .dot-image').node() as Element | null ?? point,
    });
    // No-op for an image point (no circle inside to grow). Its own transition name, so it
    // runs alongside the enter rise rather than cancelling it (see DOT_HOVER_TRANSITION);
    // it only takes over the entry's size tween, which it would otherwise fight over `r`.
    select(point).select('.dot')
      .interrupt(DOT_GROW_TRANSITION)
      .transition(DOT_HOVER_TRANSITION)
      .duration(duration / 3)
      .attr('r', this.hoverDotRadius)
      .attr('fill', d.color ?? this.colors[index]);
  }

  /**
   * Ends the current hover, if there is one: hides the tooltip and shrinks the dot back. Shared by
   * the point's own mouseout and the zoom handler, which has to end a hover the browser won't
   * (the point moves, the cursor doesn't - see `buildChart`'s zoom callback).
   */
  private leavePoint(): void {
    if (!this.hoveredPoint) {
      return;
    }
    const point = this.hoveredPoint;
    this.hoveredPoint = null;
    this.hideTooltip();
    this.focusPointRange(null);
    select(point).select('.dot')
      .interrupt(DOT_GROW_TRANSITION)
      .transition(DOT_HOVER_TRANSITION)
      .duration(this.transitionService.getTransitionDuration() / 3)
      .attr('r', this.dotRadius)
      .attr('fill', '#fff');
  }

  /**
   * Where a point's group goes: its true coordinate, plus - for a fanned-out point - however far
   * its ring had to be shifted to stay inside the plot area at these scales. The shift is on the
   * group rather than the child because it changes as zoom moves the coordinate (the ring offset,
   * on the child, doesn't), and this is the one attribute zoom already updates. None for a point
   * with no value, which has no coordinate (and is hidden, see `pointDisplay`).
   */
  private pointTransform(d: PcacData, i: number, scales: PlaChartScales): string | null {
    if (!hasValue(d)) {
      return null;
    }
    const { x, y } = this.pointPlacement(d, i, scales);
    return `translate(${x}, ${y})`;
  }

  /**
   * The `display` of a point's group at these scales: shown while its center is inside the plot
   * area, `none` once zoom has carried it past an edge. Together with the clip-path's buffer this
   * is what bounds how far a mark may hang over an axis: a point on the edge is drawn whole, half
   * of it outside the plot, and that half is the most that ever shows - the alternative, letting
   * the clip-path's buffer do the work, showed a point up to a whole half-mark beyond the axis
   * with its center already outside. Also takes it out of hover's reach, as a hidden group
   * receives no pointer events.
   *
   * A point with no value to plot isn't drawn at all - the same test the line/area uses to leave
   * a gap (`hasValue`). An empty string used to slip through: the scale reads `''` as 0, so the
   * line left a gap while a dot sat (hoverable) on the baseline.
   */
  private pointDisplay(d: PcacData, i: number, scales: PlaChartScales): string | null {
    return hasValue(d) && this.pointVisible(d, i, scales) ? null : 'none';
  }

  private pointVisible(d: PcacData, i: number, scales: PlaChartScales): boolean {
    const { x, y } = this.markCenter(d, i, scales);
    // A hair of slack, so a point on the domain's edge isn't lost to a rescaled scale landing on
    // -0.0000001 instead of 0.
    const slack = 0.5;
    return x >= -slack && x <= this.width + slack && y >= -slack && y <= this.height + slack;
  }

  /** Where the point's group is drawn: its coordinate plus its ring's shift, if it's fanned out. */
  private pointPlacement(d: PcacData, i: number, scales: PlaChartScales): PlaPoint {
    const { x, y } = this.pointPosition(d, i, scales);
    const shift = this.shiftOf(d, scales);
    return { x: x + shift.dx, y: y + shift.dy };
  }

  /** Where the mark itself is centered: the group's placement plus the ring offset on the child. */
  private markCenter(d: PcacData, i: number, scales: PlaChartScales): PlaPoint {
    const { x, y } = this.pointPlacement(d, i, scales);
    const offset = this.offsetOf(d);
    return { x: x + offset.dx, y: y + offset.dy };
  }

  /** A fan-out sits on its members' true coordinate, with no shift applied; any member locates it. */
  private fanOutTransform(group: PlaCoincidentGroup, scales: PlaChartScales): string {
    const { data, index } = group.members[0];
    const { x, y } = this.pointPosition(data, index, scales);
    return `translate(${x}, ${y})`;
  }

  private pointPosition(d: PcacData, i: number, scales: PlaChartScales): PlaPoint {
    return { x: getXFormat(this.xAxis.format, d, i, scales.x), y: scales.y(d.value as number) };
  }

  /** A member's ring offset from the shared coordinate, `0` for a point that isn't fanned out. */
  private offsetOf(d: PcacData): PlaPointOffset {
    return this.fanOutOffsets.get(d) ?? { dx: 0, dy: 0 };
  }

  /** How far `d`'s ring is moved back into the plot area at these scales (see `fanOutShift`). */
  private shiftOf(d: PcacData, scales: PlaChartScales): PlaPointOffset {
    const group = this.coincidentOf.get(d);
    if (!group || !this.fanOutOffsets.has(d)) {
      return { dx: 0, dy: 0 };
    }
    const { data, index } = group.members[0];
    const offsets = group.members.map((member) => this.offsetOf(member.data));
    return fanOutShift(this.pointPosition(data, index, scales), offsets, { width: this.width, height: this.height });
  }

  /** Where a spoke ends, relative to its anchor: where the member is drawn, ring offset plus shift. */
  private spokeEnd(member: PlaCoincidentPoint, scales: PlaChartScales): PlaPointOffset {
    const offset = this.offsetOf(member.data);
    const shift = this.shiftOf(member.data, scales);
    return { dx: offset.dx + shift.dx, dy: offset.dy + shift.dy };
  }

  /** The other points at `d`'s coordinate, for the tooltip context (see `PcacTooltipContext.coincident`). */
  private coincidentWith(d: PcacData): PcacTooltipCoincident[] {
    const group = this.coincidentOf.get(d);
    if (!group) {
      return [];
    }
    return group.members
      .filter((member) => member.data !== d)
      .map((member) => ({ data: member.data, parent: member.series, index: member.index, parentIndex: member.seriesIndex }));
  }
}
