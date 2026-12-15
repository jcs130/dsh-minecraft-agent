// DSH transports images. Capture, ownership and scene selection belong to the SDK.
const loopback = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?\/v1\/?$/i;

/** Verify the explicitly configured Qwen llama.cpp route only. No credentials,
 * redirects, provider discovery, or automatic retries. */
export async function verifiedLocalVision(config, { attachments, fetchImpl = globalThis.fetch, signal } = {}) {
  const make = reason => {
    const enabled = reason === 'verified';
    const accepts = mime => enabled && mime === 'image/png';
    async function admit(value) {
      const content = value?.content;
      if (!Array.isArray(content)) return value;
      const images = content.filter(block => block?.type === 'image');
      if (!images.length) return value;
      // MCP image data is not a DSH attachment. Let the host's store validate
      // bytes and batch limits, then keep only its durable references.
      if (enabled && !signal?.aborted && images.every(b => accepts(b.mimeType) && typeof b.data === 'string')) {
        try {
          const admitted = await attachments.admitPromptContent(images.map(({ mimeType, data }) =>
            ({ type: 'image', mediaType: mimeType, data })));
          if (admitted.length === images.length && admitted.every(b => b.type === 'image' && b.attachment)) {
            let i = 0;
            return { ...value, content: content.map(block => block.type === 'image' ? admitted[i++] : block) };
          }
        } catch { /* An attachment failure must not change a body receipt. */ }
      }
      const notice = '本次没有向模型交付图像。请使用现场文字读数，勿声称看过画面。';
      const rest = content.filter(block => block?.type !== 'image');
      if (!value.structuredContent) return { ...value, content: [{ type: 'text', text: notice }, ...rest] };
      const data = value.structuredContent;
      return { ...value, content: rest, structuredContent: { ...data,
        hostNotice: [data.hostNotice, notice].filter(Boolean).join('\n') } };
    }
    return { enabled, accepts, reason, admit };
  };
  if (config?.vision?.enabled !== true) return make('disabled');
  const { baseURL } = config.vision;
  if (config.provider !== 'qwen-local' || typeof config.model !== 'string' || !config.model.trim() ||
      typeof baseURL !== 'string' || !loopback.test(baseURL)) return make('invalid-route');
  if (typeof attachments?.admitPromptContent !== 'function' || typeof attachments?.readImage !== 'function')
    return make('no-attachments');
  try {
    const url = new URL('/props', baseURL);
    const timeout = AbortSignal.timeout(2500);
    const bound = signal ? AbortSignal.any([signal, timeout]) : timeout;
    bound.throwIfAborted();
    const response = await fetchImpl(url.href, { signal: bound, redirect: 'error', credentials: 'omit' });
    if (!response.ok) {
      await response.body?.cancel();
      return make('unavailable');
    }
    const props = await response.json();
    bound.throwIfAborted();
    if (props?.model_alias !== config.model) return make('model-mismatch');
    return make(props.modalities?.vision === true ? 'verified' : 'no-vision');
  } catch { return make('unavailable'); }
}
