import { BaseType, Selection } from 'd3-selection';
import { PcacFormatEnum } from '../../../core/chart.model';
import { PcacBand } from '../../plot-line-area-chart.model';
import { valuePosition } from './reference-lines.builder';
import { PlaChartScales } from './scales.builder';

/**
 * Draws `bands` into one `.bands` group, clipped to the plot (`clipPathId`) so a band zoomed past
 * an edge is cut there, each a `rect.band`. Hidden from screen readers, as the grid is.
 */
export function drawBands(
  svg: Selection<SVGGElement, unknown, BaseType, unknown>,
  bands: Partial<PcacBand>[] | undefined,
  scales: PlaChartScales,
  xFormat: PcacFormatEnum | undefined,
  width: number,
  height: number,
  clipPathId: string,
): void {
  if (!bands?.length) {
    return;
  }
  svg.append('g')
    .attr('class', 'bands')
    .attr('clip-path', `url(#${clipPathId})`)
    .attr('aria-hidden', 'true')
    .selectAll('.band')
    .data(bands.map((band): PcacBand => ({ ...new PcacBand(), ...band })))
    .enter().append('rect')
    .attr('class', (band: PcacBand) => `band band-${band.axis}`)
    .style('--pcac-band-color', (band: PcacBand) => band.color ?? null);
  positionBands(svg, scales, xFormat, width, height);
}

/** Places the chart's bands against `scales`: on the first draw and again on every zoom. */
export function positionBands(
  svg: Selection<SVGGElement, unknown, BaseType, unknown>,
  scales: PlaChartScales,
  xFormat: PcacFormatEnum | undefined,
  width: number,
  height: number,
): void {
  // Each band's ends in plot pixels, lowest first; null when either doesn't place
  const span = (band: PcacBand): [number, number] | null => {
    const a = valuePosition(band.axis, band.start, scales, xFormat);
    const b = valuePosition(band.axis, band.end, scales, xFormat);
    return a === null || b === null ? null : [Math.min(a, b), Math.max(a, b)];
  };
  const from = (band: PcacBand) => span(band)?.[0] ?? 0;
  const size = (band: PcacBand) => {
    const ends = span(band);
    return ends ? ends[1] - ends[0] : 0;
  };
  svg.selectAll<SVGRectElement, PcacBand>('.band')
    .attr('display', (band: PcacBand) => span(band) === null ? 'none' : null)
    .attr('x', (band: PcacBand) => band.axis === 'x' ? from(band) : 0)
    .attr('y', (band: PcacBand) => band.axis === 'x' ? 0 : from(band))
    .attr('width', (band: PcacBand) => band.axis === 'x' ? size(band) : width)
    .attr('height', (band: PcacBand) => band.axis === 'x' ? height : size(band));
}
