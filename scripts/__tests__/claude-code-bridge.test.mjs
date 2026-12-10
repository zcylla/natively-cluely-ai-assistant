import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createClaudeBridge, prepareClaudeInput } from '../claude-code-bridge.mjs';

const token = 'test-credential-with-at-least-32-characters';
const message = { model: 'claude-code-sonnet', messages: [{ role: 'system', content: 'Use short bullets.' }, { role: 'user', content: 'Explain SLOs.' }] };

test('system instructions, PDF text, and screenshot image blocks reach Claude Code', () => {
  const prepared = prepareClaudeInput({ ...message, messages: [message.messages[0], { role: 'user', content: [{ type: 'text', text: 'PDF context: service target is 99.9%' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,YWJj' } }] }] });
  assert.equal(prepared.model, 'sonnet');
  assert.equal(prepared.instructions, 'Use short bullets.');
  assert.equal(prepared.content[0].text, 'PDF context: service target is 99.9%');
  assert.deepEqual(prepared.content[1], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YWJj' } });
  assert.throws(() => prepareClaudeInput({ ...message, model: 'unapproved-model' }), /Choose/);
  assert.throws(() => prepareClaudeInput({ ...message, messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.com/private.png' } }] }] }), /base64/);
});

async function withBridge(run, failure = false) {
  const calls = [];
  const fake = `let s='';process.stdin.on('data',c=>s+=c);process.stdin.on('end',()=>{const input=JSON.parse(s);if(input.message.content[0].text!=='Explain SLOs.')process.exit(2);${failure
    ? `console.log(JSON.stringify({type:'result',is_error:true,result:'Subscription limit reached.'}));`
    : `for(const text of ['Quick ','answer.'])console.log(JSON.stringify({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text}}}));console.log(JSON.stringify({type:'result',is_error:false,result:'Quick answer.'}));`}});`;
  const server = createClaudeBridge({ command: 'claude', token, workDir: process.cwd() }, (_command, args, options) => {
    calls.push(args);
    return spawn(process.execPath, ['-e', fake], options);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/v1/chat/completions`;
  try { await run(url, calls); } finally { await new Promise(resolve => server.close(resolve)); }
}

test('requests require the local bridge credential', () => withBridge(async (url, calls) => {
  const response = await fetch(url, { method: 'POST', body: JSON.stringify(message) });
  assert.equal(response.status, 401);
  assert.equal(calls.length, 0);
}));

test('partial CLI output streams without repeating the final answer', () => withBridge(async (url, calls) => {
  const response = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(message) });
  const events = (await response.text()).split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
  assert.equal(events.map(event => event.choices[0].delta.content || '').join(''), 'Quick answer.');
  const args = calls[0];
  assert.equal(args[args.indexOf('--tools') + 1], '');
  assert.equal(args[args.indexOf('--effort') + 1], 'low');
  assert.ok(args.includes('--no-session-persistence'));
  assert.ok(args.includes('--restricted'));
}));

test('non-streaming clients receive an OpenAI-compatible answer', () => withBridge(async url => {
  const response = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ ...message, stream: false }) });
  assert.equal((await response.json()).choices[0].message.content, 'Quick answer.');
}));

test('a CLI subscription error is reported instead of an empty successful answer', () => withBridge(async url => {
  const response = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(message) });
  assert.equal(response.status, 502);
  assert.match((await response.json()).error.message, /Subscription limit/);
}, true));
