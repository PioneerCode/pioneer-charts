import { ElementRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PlaChartBuilder } from './chart.builder';
import { PlaChartEffectsBuilder } from './effects.builders';
import { PcacLineAreaChartConfig, PcacLineAreaPlotChartConfigType } from '../../plot-line-area-chart.model';
import { PcacData, PcacFormatEnum } from '../../../core/chart.model';

/** Same technique as chart.builder.point-image.spec.ts. */
function chartElm(width = 800): ElementRef {
  const parent = document.createElement('div');
  Object.defineProperty(parent, 'clientWidth', { value: width, configurable: true });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  parent.appendChild(svg);
  document.body.appendChild(parent);
  return { nativeElement: svg } as ElementRef;
}

function point(key: number, value: number | null, extra: Partial<PcacData> = {}): PcacData {
  return { key, value, hide: false, data: [], ...extra };
}

/** A line with a gap of each kind of mark: a dot, one with a gauge ring, an image. */
const WITH_GAPS: PcacLineAreaChartConfig = {
  height: 200,
  enableEffects: false,
  enableZoomX: false,
  enableZoomY: false,
  xAxis: { format: PcacFormatEnum.Decimal, domainMin: 0, domainMax: 100 },
  yAxis: { domainMin: 0, domainMax: 100 },
  pointImage: { maxWidth: 40, maxHeight: 40 },
  pointGauge: {},
  data: [{
    key: 'line', value: null, hide: false, data: [
      point(10, 40),
      point(20, null),
      point(30, null, { gauge: 0.5 }),
      point(40, null, { image: 'ball.png' }),
      point(50, 60, { gauge: 0.5 }),
    ],
  }],
} as PcacLineAreaChartConfig;

function build(cfg: PcacLineAreaChartConfig): SVGSVGElement {
  const builder = TestBed.runInInjectionContext(() => new PlaChartBuilder());
  const elm = chartElm(800);
  builder.buildChart(elm, cfg, PcacLineAreaPlotChartConfigType.Line);
  return elm.nativeElement;
}

/** Each attribute in the chart a browser would reject as NaN, as "element.attribute=value". */
function nanAttributes(svg: SVGSVGElement): string[] {
  return Array.from(svg.querySelectorAll('*')).flatMap((element) => Array.from(element.attributes)
    .filter((attribute) => attribute.value.includes('NaN'))
    .map((attribute) => `${element.getAttribute('class') ?? element.tagName}.${attribute.name}=${attribute.value}`));
}

describe('PlaChartBuilder gaps', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [PlaChartEffectsBuilder] });
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  // A browser logs an error for each: hundreds for a chart of samples with a few hours unread
  it('places nothing at NaN for a point with no value', () => {
    expect(nanAttributes(build(WITH_GAPS))).toEqual([]);
  });

  it('still leaves each point with no value hidden, and draws the others', () => {
    const points = Array.from(build(WITH_GAPS).querySelectorAll<SVGGElement>('.point'));

    expect(points.map((p) => p.getAttribute('display'))).toEqual([null, 'none', 'none', 'none', null]);
    expect(points.map((p) => p.querySelectorAll('.dot, .dot-image, .point-gauge').length)).toEqual([1, 0, 0, 0, 2]);
  });
});
