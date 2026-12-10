import { PcacBand, PcacFormatEnum, PcacLineChartConfig } from '@pioneer-code/pioneer-charts';

/** The shade the hours the heating was on are drawn in: pale, as it lies under the line. */
export const HEATING_COLOR = 'rgba(214, 92, 42, 0.12)';

/**
 * The Line Chart page's band demo: a room's temperature every 2 hours over a day, with the hours its
 * heating was on shaded. Fixed, so the pre-rendered page and the browser draw the same thing.
 */
const TEMPERATURE = [17.4, 17.1, 18.9, 20.6, 21.2, 20.7, 20.1, 19.8, 20.9, 21.3, 19.6, 18.4, 17.8];
const START = Date.UTC(2026, 10, 18);
const HOUR_MS = 60 * 60 * 1000;
const at = (hours: number) => new Date(START + hours * HOUR_MS).toISOString();

export const HEATING_ON: Partial<PcacBand>[] = [
  { start: at(3), end: at(8), color: HEATING_COLOR },
  { start: at(15), end: at(19), color: HEATING_COLOR },
];

export function heatingConfig(): PcacLineChartConfig {
  const reading = TEMPERATURE.map((value, i) => ({ key: at(i * 2), value, hide: false, data: [] }));
  return {
    ...new PcacLineChartConfig(),
    height: 200,
    ariaLabel: 'Temperature over a day, with the heating on from 03:00 to 08:00 and 15:00 to 19:00 shaded',
    data: [{ key: 'Temperature', value: null, hide: false, data: reading }],
    xAxis: { format: PcacFormatEnum.DateTime, domainMin: reading[0].key, domainMax: reading[reading.length - 1].key },
    yAxis: { format: PcacFormatEnum.Decimal, domainMin: 16, domainMax: 23 },
    bands: HEATING_ON,
  };
}
