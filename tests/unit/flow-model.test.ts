/** @jest-environment node */
import { flowJson } from '@/lib/flow/model';
jest.mock('@/lib/flow/model-budget', () => ({ chargeFlowModel: jest.fn() }));

test('distinguishes model deadlines from caller cancellation', async () => {
  const key = process.env.FLOW_API_KEY;
  process.env.FLOW_API_KEY = 'test-only';
  const timeout = new AbortController();
  const deadline = jest.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
  const fetcher = jest.spyOn(global, 'fetch').mockImplementation(async () => {
    timeout.abort(); throw new DOMException('Timeout', 'TimeoutError');
  });
  try {
    await expect(flowJson('', {}, new AbortController().signal)).rejects.toMatchObject({ code: 'MODEL_TIMEOUT', status: 504 });
    const caller = new AbortController();
    fetcher.mockImplementation(async () => { caller.abort(); throw new DOMException('Cancelled', 'AbortError'); });
    await expect(flowJson('', {}, caller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  } finally {
    deadline.mockRestore(); fetcher.mockRestore();
    if (key === undefined) delete process.env.FLOW_API_KEY; else process.env.FLOW_API_KEY = key;
  }
});

describe('model stream terminator', () => {
  const key = process.env.FLOW_API_KEY;
  beforeEach(() => { process.env.FLOW_API_KEY = 'test-only'; });
  afterEach(() => {
    jest.restoreAllMocks();
    if (key === undefined) delete process.env.FLOW_API_KEY;
    else process.env.FLOW_API_KEY = key;
  });

  const stream = (reason: string | null, content: string, done = true) => {
    const payload = 'data: ' + JSON.stringify({ choices: [{ delta: { content }, finish_reason: reason }] }) +
      '\r\n\r\ndata: {"choices":[],"usage":{"completion_tokens":8}}\n\n';
    const cancel = jest.fn(() => new Promise<void>(() => {}));
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const bytes = new TextEncoder().encode(payload);
        for (let i = 0; i < bytes.length; i += 2) controller.enqueue(bytes.slice(i, i + 2));
        if (done) {
          controller.enqueue(new TextEncoder().encode('data: [DO'));
          controller.enqueue(new TextEncoder().encode('NE]\r\n\r\n'));
          // Neither EOF nor the cancellation promise will settle.
        } else controller.close();
      },
      cancel,
    });
    jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, body,
      headers: { get: (name: string) => name === 'content-type' ? 'text/event-stream' : null } } as Response);
    const progress = jest.fn(async () => {});
    return { result: flowJson('read', {}, new AbortController().signal, { onProgress: progress }), progress, cancel, body };
  };

  test.each([true, false])('completes with finish_reason=stop, terminal event=%s', async done => {
    const payload = { frames: [{ reflection: '清泉石上流。' }] };
    const { result, progress, cancel, body } = stream('stop', JSON.stringify(payload), done);
    await expect(result).resolves.toEqual(payload);
    expect(progress).toHaveBeenCalledWith(payload);
    expect(body.locked).toBe(false);
    expect(cancel).toHaveBeenCalledTimes(done ? 1 : 0);
  });

  test.each([['length', '{}', 'MODEL_TRUNCATED'], [null, '{}', 'MODEL_INVALID'], ['stop', '{"frames":[', 'MODEL_INVALID']])(
    'the terminal event never validates a bad result with finish=%s and text=%s', async (reason, content, code) => {
      const { result, cancel } = stream(reason ?? null, content!);
      await expect(result).rejects.toMatchObject({ code });
      expect(cancel).toHaveBeenCalledTimes(1);
    });
});
