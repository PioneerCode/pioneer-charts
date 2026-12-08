import { ElementRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PlaChartBuilder } from './chart.builder';
import { PlaChartEffectsBuilder } from './effects.builders';
import { PcacLineAreaPlotChartConfigType } from '../../plot-line-area-chart.model';
import { PcacLineChartConfig } from '../../line/line.model';
import { PcacData, PcacFormatEnum } from '../../../core/chart.model';
import { PcacTransitionService } from '../../../core/transition.service';

/** Same technique as chart.builder.point-color.spec.ts. */
function chartElm(width = 800): ElementRef {
  const parent = document.createElement('div');
  Object.defineProperty(parent, 'clientWidth', { value: width, configurable: true });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  parent.appendChild(svg);
  document.body.appendChild(parent);
  return { nativeElement: svg } as ElementRef;
}

function point(key: number, value: number): PcacData {
  return { key, value, hide: false, data: [] };
}

/** A reading and the target it's held to: the target dashed. */
function config(): PcacLineChartConfig {
  return {
    height: 200,
    enableEffects: false,
    enableZoomX: false,
    enableZoomY: false,
    xAxis: { format: PcacFormatEnum.Decimal, domainMin: 0, domainMax: 100 },
    yAxis: { domainMin: 0, domainMax: 100 },
    data: [
      { key: 'Reading', value: null, hide: false, data: [point(20, 40), point(80, 50)] },
      { key: 'Target', value: null, hide: false, dashed: true, data: [point(20, 45), point(80, 45)] },
    ],
  };
}

function build(type: PcacLineAreaPlotChartConfigType): SVGSVGElement {
  const builder = TestBed.runInInjectionContext(() => new PlaChartBuilder());
  const elm = chartElm();
  builder.buildChart(elm, config(), type);
  return elm.nativeElement;
}

describe('PlaChartBuilder dashed series', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [PlaChartEffectsBuilder] });
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.spyOn(TestBed.inject(PcacTransitionService), 'getTransitionDuration').mockReturnValue(0);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('draws a dashed series\' line dashed, and every other solid', () => {
    const svg = build(PcacLineAreaPlotChartConfigType.Line);

    expect(Array.from(svg.querySelectorAll('.line')).map((line) => line.getAttribute('stroke-dasharray')))
      .toEqual([null, '6 4']);
  });

  it('leaves its points\' dots whole', () => {
    const svg = build(PcacLineAreaPlotChartConfigType.Line);

    expect(Array.from(svg.querySelectorAll('.point .dot')).every((dot) => !dot.hasAttribute('stroke-dasharray')))
      .toBe(true);
  });
});
