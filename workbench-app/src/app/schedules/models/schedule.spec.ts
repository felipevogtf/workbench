import { describeSchedule } from './schedule';

describe('how a schedule reads', () => {
  it('names the days from Monday, and the hour', () => {
    expect(describeSchedule({ days: [4, 1], time: '03:00', firstWeekOnly: false })).toBe(
      'lun y jue a las 03:00',
    );
    expect(
      describeSchedule({ days: [0, 1, 2, 3, 4, 5, 6], time: '08:30', firstWeekOnly: false }),
    ).toBe('todos los días a las 08:30');
    expect(describeSchedule({ days: [1, 3, 5], time: '03:00', firstWeekOnly: false })).toBe(
      'lun, mié y vie a las 03:00',
    );
  });

  it('says «the first … of the month» when it is only the first week', () => {
    expect(describeSchedule({ days: [0], time: '09:00', firstWeekOnly: true })).toBe(
      'el primer dom del mes a las 09:00',
    );
  });
});
