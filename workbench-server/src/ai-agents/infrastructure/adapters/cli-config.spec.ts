import { ConfigService } from '@nestjs/config';
import { maxBudgetUsd } from './cli-config';

const config = (value?: string) =>
  ({ get: () => value }) as unknown as ConfigService;

describe('the spending cap of a server agent', () => {
  it('is 10 dollars unless AGENT_MAX_BUDGET_USD says otherwise', () => {
    expect(maxBudgetUsd(config())).toBe(10);
    expect(maxBudgetUsd(config('2.5'))).toBe(2.5);
    expect(maxBudgetUsd(config('0'))).toBe(10);
    expect(maxBudgetUsd(config('mucho'))).toBe(10);
  });
});
