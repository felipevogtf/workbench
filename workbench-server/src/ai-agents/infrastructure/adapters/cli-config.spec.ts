import { ConfigService } from '@nestjs/config';
import { maxBudgetUsd } from './cli-config';

const config = (value?: string) =>
  ({ get: () => value }) as unknown as ConfigService;

describe('the spending cap of a server agent', () => {
  it('only exists when AGENT_MAX_BUDGET_USD sets one', () => {
    expect(maxBudgetUsd(config())).toBeNull();
    expect(maxBudgetUsd(config('2.5'))).toBe(2.5);
    expect(maxBudgetUsd(config('0'))).toBeNull();
    expect(maxBudgetUsd(config('mucho'))).toBeNull();
  });
});
