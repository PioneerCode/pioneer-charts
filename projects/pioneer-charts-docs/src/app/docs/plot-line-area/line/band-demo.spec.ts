import { HEATING_COLOR, heatingConfig } from './band-demo';

describe('the Line Chart page\'s band demo', () => {
  it('shades the hours the heating was on, within the day the x axis spans', () => {
    const config = heatingConfig();
    const [first, last] = [config.xAxis?.domainMin as string, config.xAxis?.domainMax as string];

    expect(config.bands?.length).toBe(2);
    for (const band of config.bands ?? []) {
      expect(band.color).toBe(HEATING_COLOR);
      expect(String(band.start) >= first && String(band.end) <= last && String(band.start) < String(band.end)).toBe(true);
    }
  });

  it('draws the same thing on every build, so the pre-rendered page matches the browser', () => {
    expect(heatingConfig()).toEqual(heatingConfig());
  });
});
