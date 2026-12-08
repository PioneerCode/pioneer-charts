import { COLOR, setpointConfig } from './dashed-line-demo';

describe('the Line Chart page\'s dashed line demo', () => {
  it('draws the reading solid and its setpoint dashed, both in one color', () => {
    const config = setpointConfig();

    expect(config.data.map((series) => [series.key, series.dashed ?? false])).toEqual([
      ['Temperature', false],
      ['Setpoint', true],
    ]);
    expect(config.colorOverride).toEqual([COLOR, COLOR]);
  });

  it('gives both a point at each time, spanned by the x axis: a time axis with no domain draws no line', () => {
    const config = setpointConfig();
    const [reading, setpoint] = config.data.map((series) => series.data.map((p) => p.key));

    expect(setpoint).toEqual(reading);
    expect([config.xAxis?.domainMin, config.xAxis?.domainMax]).toEqual([reading[0], reading[reading.length - 1]]);
  });

  it('draws the same thing on every build, so the pre-rendered page matches the browser', () => {
    expect(setpointConfig()).toEqual(setpointConfig());
  });
});
