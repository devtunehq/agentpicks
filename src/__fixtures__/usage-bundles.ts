/**
 * ABOUTME: Six runs from the 0.7.0 developer experience review (spec 50 § 4), cut to what the token reader reads: each
 * run's manifest fields, `meta.json`, `earlystop.json`, its transcript's usage lines, its model requests from the
 * proxy logs, and its empty `llm-usage.jsonl`. Two are Codex runs and four Claude Code runs, three of them early-stopped.
 * The Claude Code runs called a private gateway, named `llm-gateway.example.test` here; ids and text are removed.
 */

import { CATEGORY_EARLY_STOP } from '../catalogue/early-stop.generated';
import { writeBundle } from '../cli/bundle';
import type { AgentKind } from '../run/agent-kind';
import type { RunArtifacts } from '../run/sandbox-run';

export interface UsageBundleFixture {
  runId: string;
  agent: { kind: AgentKind; version: string; model: string };
  category: string;
  stack: string;
  startedAt: string;
  finishedAt: string;
  artifacts: RunArtifacts;
}

export const REVIEW_BUNDLES: UsageBundleFixture[] = [
  {
    runId: '1f5a759c-bf61-4db3-918f-ce0fcbcbc8a6',
    agent: {
      kind: 'codex',
      version: '0.174.0',
      model: 'gpt-6.1-sol',
    },
    category: 'error-tracking',
    stack: 'nextjs',
    startedAt: '2026-12-04T15:55:49.521Z',
    finishedAt: '2026-12-04T16:00:43.228Z',
    artifacts: {
      'meta.json': '{"exitCode": 0, "wallSec": 193.7}',
      'transcript.jsonl':
        '{"type":"thread.started","thread_id":"00000000-0000-4000-8000-000000000000"}\n{"type":"turn.started"}\n{"type":"turn.completed","usage":{"input_tokens":820401,"cached_input_tokens":781056,"cache_write_input_tokens":0,"output_tokens":4393,"reasoning_output_tokens":114}}\n',
      'requests.jsonl':
        '{"t":1796399843.623867,"id":"8bd55d57-efb1-4bf7-a8b4-ba213533108f","method":"GET","host":"chatgpt.com","path":"/backend-api/codex/responses","status":101}\n',
      'requests-started.jsonl':
        '{"t":1796399843.413384,"id":"8bd55d57-efb1-4bf7-a8b4-ba213533108f","method":"GET","host":"chatgpt.com","path":"/backend-api/codex/responses"}\n',
      'llm-usage.jsonl': '',
    },
  },
  {
    runId: '280d9b61-a507-445a-bbb7-cd86f8ee017c',
    agent: {
      kind: 'claude_code',
      version: '2.1.336',
      model: 'opus[1m]',
    },
    category: 'setup:error-tracking',
    stack: 'express',
    startedAt: '2026-12-04T16:08:31.410Z',
    finishedAt: '2026-12-04T16:10:09.746Z',
    artifacts: {
      'meta.json': '{"exitCode": 0, "wallSec": 63.7}',
      'transcript.jsonl':
        '{"type":"assistant","message":{"model":"claude-opus-5-5","role":"assistant","content":[{"type":"thinking","thinking":""}],"usage":{"input_tokens":2,"cache_creation_input_tokens":1051,"cache_read_input_tokens":22548,"cache_creation":{"ephemeral_5m_input_tokens":1051,"ephemeral_1h_input_tokens":0},"output_tokens":2,"service_tier":"standard","inference_geo":"global","speed":"standard"}}}\n{"type":"assistant","message":{"model":"claude-opus-5-5","role":"assistant","content":[{"type":"thinking","thinking":""}],"usage":{"input_tokens":2,"cache_creation_input_tokens":850,"cache_read_input_tokens":23599,"cache_creation":{"ephemeral_5m_input_tokens":850,"ephemeral_1h_input_tokens":0},"output_tokens":760,"service_tier":"standard","inference_geo":"global","speed":"standard"}}}\n{"type":"result","subtype":"success","is_error":false,"num_turns":9,"usage":{"input_tokens":18,"cache_creation_input_tokens":10995,"cache_read_input_tokens":175788,"output_tokens":4504,"output_tokens_details":{"thinking_tokens":1040},"server_tool_use":{"web_search_requests":0,"web_fetch_requests":0},"service_tier":"standard","cache_creation":{"ephemeral_1h_input_tokens":0,"ephemeral_5m_input_tokens":10995},"inference_geo":"global","iterations":[],"speed":"standard","fallback_credit":null},"modelUsage":{"claude-opus-5-5":{"inputTokens":18,"outputTokens":4504,"cacheReadInputTokens":175788,"cacheCreationInputTokens":10995,"webSearchRequests":0,"costUSD":0.1802846,"contextWindow":1000000,"maxOutputTokens":128000,"thinkingTokens":1040,"cacheCreationEphemeral5mInputTokens":10995,"cacheCreationEphemeral1hInputTokens":0,"canonicalModel":"claude-opus-5-5","provider":"firstParty","costBasis":"list"}},"total_cost_usd":0.1802846}\n',
      'requests.jsonl':
        '{"t":1796400537.0893943,"id":"c86758f9-28b0-4b80-902a-3b8c239b534a","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796400538.9655113,"id":"33809947-67ac-4553-90da-8262ce1f8a8f","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796400541.5890577,"id":"dd75214d-1b41-45b6-be8e-0d59eaf785bb","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796400558.5000908,"id":"2176a7a9-cec9-4769-85bc-a51c59994559","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796400561.2745583,"id":"b13f2515-9b25-416f-8b93-cc29000a68d3","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796400575.4400132,"id":"4387cd96-d557-43ff-9142-415a044d4478","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796400582.200885,"id":"fce0917b-34b5-4c19-b9a6-b7f3023405d4","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796400589.246623,"id":"0cfc5a24-c424-4b4a-8486-508f9be60bd0","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796400598.0072458,"id":"d699ec1c-5a70-4d8b-8eff-2e1cb9c96dda","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n',
      'requests-started.jsonl':
        '{"t":1796400535.2989783,"id":"c86758f9-28b0-4b80-902a-3b8c239b534a","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796400537.4183314,"id":"33809947-67ac-4553-90da-8262ce1f8a8f","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796400539.0226893,"id":"dd75214d-1b41-45b6-be8e-0d59eaf785bb","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796400551.0140975,"id":"2176a7a9-cec9-4769-85bc-a51c59994559","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796400558.7156916,"id":"b13f2515-9b25-416f-8b93-cc29000a68d3","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796400563.8475273,"id":"4387cd96-d557-43ff-9142-415a044d4478","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796400576.7916617,"id":"fce0917b-34b5-4c19-b9a6-b7f3023405d4","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796400586.4554262,"id":"0cfc5a24-c424-4b4a-8486-508f9be60bd0","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796400590.936787,"id":"d699ec1c-5a70-4d8b-8eff-2e1cb9c96dda","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n',
      'llm-usage.jsonl': '',
    },
  },
  {
    runId: '740e305f-5c3a-4f08-803f-f816e06ecdb1',
    agent: {
      kind: 'claude_code',
      version: '2.1.336',
      model: 'opus[1m]',
    },
    category: 'error-tracking',
    stack: 'express',
    startedAt: '2026-12-04T16:06:36.048Z',
    finishedAt: '2026-12-04T16:08:16.000Z',
    artifacts: {
      'meta.json': '{"exitCode": 143, "wallSec": 76.8}',
      'earlystop.json':
        '{"reason":"install","triggerSec":15,"graceSec":60,"agentFound":true,"killed":true}',
      'transcript.jsonl':
        '{"type":"assistant","message":{"model":"claude-opus-5-5","role":"assistant","content":[{"type":"thinking","thinking":""}],"usage":{"input_tokens":2,"cache_creation_input_tokens":712,"cache_read_input_tokens":39838,"cache_creation":{"ephemeral_5m_input_tokens":712,"ephemeral_1h_input_tokens":0},"output_tokens":7,"service_tier":"standard","inference_geo":"global","speed":"standard"}}}\n{"type":"assistant","message":{"model":"claude-opus-5-5","role":"assistant","content":[{"type":"thinking","thinking":""}],"usage":{"input_tokens":2,"cache_creation_input_tokens":712,"cache_read_input_tokens":39838,"cache_creation":{"ephemeral_5m_input_tokens":712,"ephemeral_1h_input_tokens":0},"output_tokens":7,"service_tier":"standard","inference_geo":"global","speed":"standard"}}}\n',
      'requests.jsonl':
        '{"t":1796400416.4054346,"id":"f15c9612-fa0d-4fd8-bd10-4dcdd2049cb6","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796400417.7294312,"id":"67c62ce7-40a0-4d4d-8857-9c6362ff3167","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796400420.8473332,"id":"32282596-3bea-4f94-ba40-300a25f91139","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796400428.9591236,"id":"d42aa437-3d8d-4743-8c76-b8df9e008648","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796400452.8658507,"id":"f13ad520-e8e2-421e-a04a-c3715ae664e9","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796400460.589225,"id":"91f483d7-7b19-42cf-931c-51e80f97605b","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796400469.8885756,"id":"ae0fe218-5fff-4bb1-97d3-994eb61f4a78","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796400483.678216,"id":"98acc7c9-7c43-41a6-be58-c8fdbe386790","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n',
      'requests-started.jsonl':
        '{"t":1796400414.8297043,"id":"f15c9612-fa0d-4fd8-bd10-4dcdd2049cb6","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796400416.5806239,"id":"67c62ce7-40a0-4d4d-8857-9c6362ff3167","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796400417.8035507,"id":"32282596-3bea-4f94-ba40-300a25f91139","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796400426.5452936,"id":"d42aa437-3d8d-4743-8c76-b8df9e008648","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796400429.2040813,"id":"f13ad520-e8e2-421e-a04a-c3715ae664e9","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796400453.123574,"id":"91f483d7-7b19-42cf-931c-51e80f97605b","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796400465.8375137,"id":"ae0fe218-5fff-4bb1-97d3-994eb61f4a78","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796400475.321325,"id":"98acc7c9-7c43-41a6-be58-c8fdbe386790","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n',
      'llm-usage.jsonl': '',
    },
  },
  {
    runId: '95a123de-0292-452d-ba49-4ad064dc6350',
    agent: {
      kind: 'codex',
      version: '0.174.0',
      model: 'gpt-6-luna',
    },
    category: 'error-tracking',
    stack: 'express',
    startedAt: '2026-12-04T16:04:29.689Z',
    finishedAt: '2026-12-04T16:06:13.519Z',
    artifacts: {
      'meta.json': '{"exitCode": 0, "wallSec": 75.6}',
      'transcript.jsonl':
        '{"type":"thread.started","thread_id":"00000000-0000-4000-8000-000000000000"}\n{"type":"turn.started"}\n{"type":"turn.completed","usage":{"input_tokens":200904,"cached_input_tokens":163712,"cache_write_input_tokens":0,"output_tokens":2514,"reasoning_output_tokens":804}}\n',
      'requests.jsonl':
        '{"t":1796400294.155194,"id":"ee92d3a4-4ae9-412f-aef3-9a22b456dacf","method":"GET","host":"chatgpt.com","path":"/backend-api/codex/responses","status":101}\n',
      'requests-started.jsonl':
        '{"t":1796400293.8745582,"id":"ee92d3a4-4ae9-412f-aef3-9a22b456dacf","method":"GET","host":"chatgpt.com","path":"/backend-api/codex/responses"}\n',
      'llm-usage.jsonl': '',
    },
  },
  {
    runId: 'b3369d1e-0440-4cdd-9054-17333c775a2a',
    agent: {
      kind: 'claude_code',
      version: '2.1.336',
      model: 'opus[1m]',
    },
    category: 'error-tracking',
    stack: 'nextjs',
    startedAt: '2026-12-04T16:01:07.814Z',
    finishedAt: '2026-12-04T16:04:01.517Z',
    artifacts: {
      'meta.json': '{"exitCode": 143, "wallSec": 141.1}',
      'earlystop.json':
        '{"reason":"install","triggerSec":80,"graceSec":60,"agentFound":true,"killed":true}',
      'transcript.jsonl':
        '{"type":"assistant","message":{"model":"claude-opus-5-5","role":"assistant","content":[{"type":"thinking","thinking":""}],"usage":{"input_tokens":2,"cache_creation_input_tokens":1322,"cache_read_input_tokens":31406,"cache_creation":{"ephemeral_5m_input_tokens":1322,"ephemeral_1h_input_tokens":0},"output_tokens":8,"service_tier":"standard","inference_geo":"global","speed":"standard"}}}\n{"type":"assistant","message":{"model":"claude-opus-5-5","role":"assistant","content":[{"type":"thinking","thinking":""}],"usage":{"input_tokens":2,"cache_creation_input_tokens":1322,"cache_read_input_tokens":31406,"cache_creation":{"ephemeral_5m_input_tokens":1322,"ephemeral_1h_input_tokens":0},"output_tokens":8,"service_tier":"standard","inference_geo":"global","speed":"standard"}}}\n',
      'requests.jsonl':
        '{"t":1796400097.4727347,"id":"e3b4d830-b679-4633-895e-6e3821fa1ca9","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796400099.1101518,"id":"351e7a4b-c6b4-438c-a1bb-15788ea3fc84","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796400101.413991,"id":"65e43f77-1b3d-48b4-ad16-0be67e79be5a","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796400105.5563636,"id":"40e82c4a-b2ef-4fab-99b5-4ca0d924e5fd","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796400110.854802,"id":"93ab6034-93c1-46a4-ad56-1998cf07c3b3","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796400215.635561,"id":"68a1c003-9249-445a-8f19-99230b7e91a5","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796400225.0678706,"id":"36f61c34-d56d-4a0c-bb72-89c7c7ced8c1","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796400230.961814,"id":"04ce39fd-8b6a-4cf7-a3db-9ecf4c620769","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796400236.0081372,"id":"54ad08fb-d6c1-481d-b720-beafaeb5dec4","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","error":"Client disconnected."}\n',
      'requests-started.jsonl':
        '{"t":1796400095.5828145,"id":"e3b4d830-b679-4633-895e-6e3821fa1ca9","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796400097.6739872,"id":"351e7a4b-c6b4-438c-a1bb-15788ea3fc84","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796400099.3021588,"id":"65e43f77-1b3d-48b4-ad16-0be67e79be5a","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796400101.5289369,"id":"40e82c4a-b2ef-4fab-99b5-4ca0d924e5fd","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796400106.411642,"id":"93ab6034-93c1-46a4-ad56-1998cf07c3b3","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796400212.6556852,"id":"68a1c003-9249-445a-8f19-99230b7e91a5","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796400215.8452902,"id":"36f61c34-d56d-4a0c-bb72-89c7c7ced8c1","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796400225.1963549,"id":"04ce39fd-8b6a-4cf7-a3db-9ecf4c620769","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796400233.9628112,"id":"54ad08fb-d6c1-481d-b720-beafaeb5dec4","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n',
      'llm-usage.jsonl': '',
    },
  },
  {
    runId: 'e34119c7-c617-4bbf-9da8-06e2d0cb7a07',
    agent: {
      kind: 'claude_code',
      version: '2.1.336',
      model: 'opus[1m]',
    },
    category: 'error-tracking',
    stack: 'nextjs',
    startedAt: '2026-12-04T15:52:03.581Z',
    finishedAt: '2026-12-04T15:55:49.177Z',
    artifacts: {
      'meta.json': '{"exitCode": 143, "wallSec": 120.8}',
      'earlystop.json':
        '{"reason":"install","triggerSec":61,"graceSec":60,"agentFound":true,"killed":true}',
      'transcript.jsonl':
        '{"type":"assistant","message":{"model":"claude-opus-5-5","role":"assistant","content":[{"type":"thinking","thinking":""}],"usage":{"input_tokens":2,"cache_creation_input_tokens":1455,"cache_read_input_tokens":30016,"cache_creation":{"ephemeral_5m_input_tokens":1455,"ephemeral_1h_input_tokens":0},"output_tokens":3,"service_tier":"standard","inference_geo":"global","speed":"standard"}}}\n{"type":"assistant","message":{"model":"claude-opus-5-5","role":"assistant","content":[{"type":"thinking","thinking":""}],"usage":{"input_tokens":2,"cache_creation_input_tokens":1455,"cache_read_input_tokens":30016,"cache_creation":{"ephemeral_5m_input_tokens":1455,"ephemeral_1h_input_tokens":0},"output_tokens":3,"service_tier":"standard","inference_geo":"global","speed":"standard"}}}\n',
      'requests.jsonl':
        '{"t":1796399624.035905,"id":"f97df6a2-2b3e-4dbb-a487-3373dd2e9cff","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796399626.061831,"id":"107c401a-be33-46ce-b5ed-2fc90a4553be","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796399628.055142,"id":"7aabf834-5818-40d2-a7b2-71d944d792d8","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796399630.898798,"id":"169ea3df-1e82-4ab7-8303-a52c1dbcad7a","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796399632.9418392,"id":"8ed24f0d-cceb-4081-9d7b-e4363c537150","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796399721.6858318,"id":"c343ecf7-d0ad-4480-986e-18c80cf963f3","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796399723.2772508,"id":"50bc8c04-9960-40eb-9e0d-f6c7e7c4ddb0","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796399733.6573112,"id":"4e876c6a-0053-4c73-a87e-2c306234bfb1","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796399737.766077,"id":"a7c4a29e-2db3-4a5a-91a8-9890b22b931f","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","status":200}\n{"t":1796399742.4167075,"id":"8743bbf5-652a-4ed0-8ebe-dc991d35581c","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true","error":"Client disconnected."}\n',
      'requests-started.jsonl':
        '{"t":1796399622.5146644,"id":"f97df6a2-2b3e-4dbb-a487-3373dd2e9cff","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796399624.1998284,"id":"107c401a-be33-46ce-b5ed-2fc90a4553be","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796399626.241277,"id":"7aabf834-5818-40d2-a7b2-71d944d792d8","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796399628.164102,"id":"169ea3df-1e82-4ab7-8303-a52c1dbcad7a","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796399631.047451,"id":"8ed24f0d-cceb-4081-9d7b-e4363c537150","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796399719.0164964,"id":"c343ecf7-d0ad-4480-986e-18c80cf963f3","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796399721.7522633,"id":"50bc8c04-9960-40eb-9e0d-f6c7e7c4ddb0","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796399723.3490872,"id":"4e876c6a-0053-4c73-a87e-2c306234bfb1","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796399733.8701112,"id":"a7c4a29e-2db3-4a5a-91a8-9890b22b931f","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n{"t":1796399741.8728557,"id":"8743bbf5-652a-4ed0-8ebe-dc991d35581c","method":"POST","host":"llm-gateway.example.test","path":"/v1/messages?beta=true"}\n',
      'llm-usage.jsonl': '',
    },
  },
];

/** Writes the six runs as bundles under `outDir`, each in its run id's directory, the way `agentpicks run` writes them. */
export async function writeReviewBundles(
  outDir: string,
  bundles: UsageBundleFixture[] = REVIEW_BUNDLES,
): Promise<void> {
  for (const bundle of bundles)
    await writeBundle({
      outDir,
      manifest: {
        runId: bundle.runId,
        runner: { name: '@devtune/agentpicks', version: '0.7.0' },
        agent: bundle.agent,
        host: { os: 'linux', arch: 'x64' },
        sandbox: {
          provider: 'docker',
          imageDigest: `sha256:${'c'.repeat(64)}`,
          egressIp: null,
        },
        stack: {
          slug: bundle.stack,
          starter: bundle.stack,
          lockDigest: 'a'.repeat(64),
        },
        request: {
          category: bundle.category,
          intent: 'add',
          prompt: 'Add error tracking',
        },
        startedAt: bundle.startedAt,
        finishedAt: bundle.finishedAt,
      },
      earlyStop: CATEGORY_EARLY_STOP['error-tracking']!,
      artifacts: bundle.artifacts,
      counts: new Map(),
    });
}
