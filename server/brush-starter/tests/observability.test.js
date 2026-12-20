import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {redact} from '../../brush-infrastructure/observability/events.js';

test('技能工具输出中的 CLI 认证参数脱敏，保留命令和普通参数',()=>{
  const secret=randomUUID();
  for(const argument of [`--client-secret "${secret}"`,`--client-secret '${secret}'`,`--client-secret ${secret}`,`--client-secret=${secret}`]){
    const command=`sender ${argument} --group-id 71036317328`;
    const output=redact({command,output:`认证命令：${command}`});
    assert.ok(!JSON.stringify(output).includes(secret));
    assert.ok(output.command.includes('--group-id 71036317328'));
    assert.ok(output.command.includes('[REDACTED]'));
    assert.deepEqual(redact(output),output);
  }
});

test('既有对象凭据和 Bearer 脱敏规则保持有效',()=>{
  const secret=randomUUID();
  assert.deepEqual(redact({authorization:secret,message:`Bearer ${secret}`,name:'技能调用验证'}),
    {authorization:'[REDACTED]',message:'Bearer [REDACTED]',name:'技能调用验证'});
});
