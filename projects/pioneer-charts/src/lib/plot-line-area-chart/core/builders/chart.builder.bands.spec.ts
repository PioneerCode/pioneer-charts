import { ElementRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { zoomIdentity, ZoomBehavior } from 'd3-zoom';
import { PlaChartBuilder } from './chart.builder';
import { PlaChartEffectsBuilder } from './effects.builders';
import { PcacLineAreaChartConfig, PcacLineAreaPlotChartConfigType } from '../../plot-line-area-chart.model';
import { PcacFormatEnum } from '../../../core/chart.model';

/** Same technique as chart.builder.reference-lines.spec.ts. */
function chartElm(width = 800): ElementRef {
  const parent = document.createElement('div');
  Object.defineProperty(parent, 'clientWidth', { value: width, configurable: true });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  parent.appendChild(svg);
  document.body.appendChild(parent);
  return { nativeElement: svg } as ElementRef;
}

function config(extra: Partial<PcacLineAreaChartConfig> = {}): PcacLineAreaChartConfig {
  return {
    height: 200,
    enableEffects: false,
    enableZoomX: false,
    enableZoomY: false,
    xAxis: { format: PcacFormatEnum.Decimal, domainMin: 0, domainMax: 100 },
    yAxis: { domainMin: 0, domainMax: 100 },
    colorOverride: [],
    data: [{
      key: 'series', value: null, hide: false,
      data: [{ key: 0, value: 50, hide: false, data: [] }, { key: 100, value: 50, hide: false, data: [] }],
    }],
    ...extra,
  };
}

function build(
  cfg: PcacLineAreaChartConfig,
  type = PcacLineAreaPlotChartConfigType.Line,
): { builder: PlaChartBuilder; svg: SVGSVGElement } {
  const builder = TestBed.runInInjectionContext(() => new PlaChartBuilder());
  const elm = chartElm(800);
  builder.buildChart(elm, cfg, type);
  return { builder, svg: elm.nativeElement };
}

/** Same technique as chart.builder.zoom.spec.ts: drive the zoom callback directly with a real transform. */
function zoomTo(builder: PlaChartBuilder, transform: typeof zoomIdentity): void {
  const zoom = (builder as unknown as { zoomBehavior: ZoomBehavior<Element, unknown> }).zoomBehavior;
  const onZoom = zoom.on('zoom') as (event: { transform: typeof zoomIdentity }) => void;
  onZoom({ transform });
}

function plotSize(builder: PlaChartBuilder): { width: number; height: number } {
  const { width, height } = builder as unknown as { width: number; height: number };
  return { width, height };
}

function rects(svg: SVGSVGElement): { x: number; y: number; width: number; height: number; display: string | null }[] {
  return Array.from(svg.querySelectorAll('rect.band')).map((rect) => ({
    x: Number(rect.getAttribute('x')),
    y: Number(rect.getAttribute('y')),
    width: Number(rect.getAttribute('width')),
    height: Number(rect.getAttribute('height')),
    display: rect.getAttribute('display'),
  }));
}

describe('PlaChartBuilder bands', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [PlaChartEffectsBuilder] });
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('draws nothing extra when none is set', () => {
    const { svg } = build(config());
    expect(svg.querySelector('.bands')).toBeNull();
  });

  it('shades an x span the plot\'s full height and a y span its full width', () => {
    const { builder, svg } = build(config({
      bands: [{ start: 20, end: 40 }, { axis: 'y', start: 25, end: 75 }],
    }));
    const { width, height } = plotSize(builder);

    expect(rects(svg)).toEqual([
      { x: width * 0.2, y: 0, width: width * 0.2, height, display: null },
      { x: 0, y: height * 0.25, width, height: height * 0.5, display: null },
    ]);
  });

  it('reads an x span as dates on a DateTime axis, whichever way round its ends are given', () => {
    const { builder, svg } = build(config({
      xAxis: { format: PcacFormatEnum.DateTime, domainMin: '2026-01-01T00:00:00Z', domainMax: '2026-01-05T00:00:00Z' },
      data: [{ key: 'series', value: null, hide: false, data: [{ key: '2026-01-01T00:00:00Z', value: 50, hide: false, data: [] }] }],
      bands: [{ start: '2026-01-03T00:00:00Z', end: '2026-01-02T00:00:00Z' }],
    }));
    const { width } = plotSize(builder);

    expect(rects(svg)[0]).toMatchObject({ x: width / 4, width: width / 4 });
  });

  it('hides a band whose ends do not place', () => {
    const { svg } = build(config({ bands: [{ start: 'not a number', end: 40 }] }));
    expect(rects(svg)[0].display).toBe('none');
  });

  it('clips the bands to the plot, colors each from its config, and hides them from screen readers', () => {
    const { svg } = build(config({ bands: [{ start: 20, end: 40, color: 'rgb(1, 2, 3)' }, { start: 60, end: 80 }] }));
    const group = svg.querySelector('.bands')!;

    expect(group.getAttribute('clip-path')).toMatch(/^url\(#pcac-clip-plot-/);
    expect(group.getAttribute('aria-hidden')).toBe('true');
    const [colored, plain] = Array.from(svg.querySelectorAll<SVGRectElement>('rect.band'));
    expect(colored.style.getPropertyValue('--pcac-band-color')).toBe('rgb(1, 2, 3)');
    expect(plain.style.getPropertyValue('--pcac-band-color')).toBe('');
  });

  it.each([
    [PcacLineAreaPlotChartConfigType.Line, '.lines'],
    [PcacLineAreaPlotChartConfigType.Area, '.areas'],
    [PcacLineAreaPlotChartConfigType.Plot, '.dots'],
  ])('draws them on a %s chart over the grid and under the reference lines and the series (%s)', (type, series) => {
    const { svg } = build(config({ bands: [{ start: 20, end: 40 }], referenceLines: [{ value: 50 }] }), type);
    const bands = svg.querySelector('.bands')!;
    const follows = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

    expect(follows(svg.querySelector('.pcac-grid')!, bands)).toBe(true);
    expect(follows(bands, svg.querySelector('.reference-lines')!)).toBe(true);
    expect(follows(bands, svg.querySelector(series)!)).toBe(true);
  });

  it('moves the bands with zoom', () => {
    const { builder, svg } = build(config({ enableZoomX: true, bands: [{ start: 20, end: 40 }] }));
    const { width } = plotSize(builder);

    // 2x on x from the left edge: 20 - 40 is now at 40% - 80% of the plot
    zoomTo(builder, zoomIdentity.scale(2));

    expect(rects(svg)[0]).toMatchObject({ x: width * 0.4, width: width * 0.4 });
  });
});
