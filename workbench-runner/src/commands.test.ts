import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { awsProblem, runAws } from './commands';

describe('awsProblem', () => {
  it('lets the queries of logs and metrics through', () => {
    for (const command of [
      'configure list-profiles',
      'logs describe-log-groups --profile sercom',
      'logs filter-log-events --profile sercom --log-group-name x --filter-pattern ERROR',
      'logs start-query --profile gl --query-string stats',
      'logs tail /aws/x --since 1h --profile melon',
      'cloudwatch get-metric-statistics --profile gl',
      'cloudwatch list-metrics --no-paginate',
    ])
      assert.equal(awsProblem(command.split(' ')), null, command);
  });

  it('rejects anything that changes things, reads files or goes somewhere else', () => {
    for (const command of [
      's3 ls',
      'iam create-user',
      'logs create-log-group --log-group-name x',
      'logs delete-log-group --log-group-name x',
      'cloudwatch put-metric-data',
      'configure get aws_secret_access_key',
      'configure list-profiles --debug',
      'logs describe-log-groups --endpoint-url http://evil',
      'logs describe-log-groups --endpoint=http://evil',
      'logs describe-log-groups --cli-input-json x',
      'logs filter-log-events --filter-pattern file:///etc/passwd',
      'logs tail /aws/x --follow',
      '--profile x logs describe-log-groups',
    ])
      assert.notEqual(awsProblem(command.split(' ')), null, command);
  });

  it('does not even run what it rejects', async () => {
    const result = await runAws(['no-existe'], ['s3', 'ls']);
    assert.equal(result.code, 1);
    assert.match(result.output, /No permitido/);
  });
});
