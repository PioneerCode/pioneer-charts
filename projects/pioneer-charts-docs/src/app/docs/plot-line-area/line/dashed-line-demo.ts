import { PcacData, PcacFormatEnum, PcacLineChartConfig } from '@pioneer-code/pioneer-charts';

/** The color both lines are drawn in: one thing, its reading and its setpoint. */
export const COLOR = '#2a78d6';

/**
 * The Line Chart page's dashed line demo: a room's temperature every 2 hours over a day, and the
 * setpoint its thermostat holds it to, lowered overnight. The reading solid, the setpoint dashed, in
 * one color. Fixed, so the pre-rendered page and the browser draw the same thing.
 */
const TEMPERATURE = [19.2, 18.6, 18.3, 18.9, 20.4, 21.1, 21.4, 21.2, 20.8, 21.3, 20.9, 19.8, 19.1];
const SETPOINT = [18.5, 18.5, 18.5, 21, 21, 21, 21, 21, 21, 21, 21, 18.5, 18.5];
const START = Date.UTC(2026, 10, 18);
const HOUR_MS = 60 * 60 * 1000;

function points(values: number[]): PcacData[] {
  return values.map((value, i) => ({
    key: new Date(START + i * 2 * HOUR_MS).toISOString(), value, hide: false, data: [],
  }));
}

export function setpointConfig(): PcacLineChartConfig {
  const reading = points(TEMPERATURE);
  return {
    ...new PcacLineChartConfig(),
    height: 200,
    ariaLabel: 'Temperature over a day, solid, against its setpoint, dashed: 18.5 °C overnight, 21 °C by day',
    colorOverride: [COLOR, COLOR],
    data: [
      { key: 'Temperature', value: null, hide: false, data: reading },
      { key: 'Setpoint', value: null, hide: false, dashed: true, data: points(SETPOINT) },
    ],
    xAxis: {
      format: PcacFormatEnum.DateTime,
      domainMin: reading[0].key as string,
      domainMax: reading[reading.length - 1].key as string,
    },
    yAxis: { format: PcacFormatEnum.Decimal, domainMin: 16, domainMax: 23 },
  };
}
