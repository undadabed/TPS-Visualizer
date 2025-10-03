type GenerationState = {
  isGenerating: boolean;
  requestAbortController: AbortController | null;
  startTimestampMs: number | null;
  generatedTokenCount: number;
  currentCharIndex: number;
  tokenBoundaries: number[];
};

type Settings = {
  tokensPerSecond: number; // desired tokens/sec
  charsPerToken: number;   // average chars per token
  latencyMs: number;       // initial delay before first token
  variability: number;     // randomness [0..1]
  text: string;            // text to stream
};

const defaultText = (
  "Large language models stream text token by token. This tool helps you feel what different tokens per second rates look like in practice. Adjust the slider to explore speeds from slow to blazing fast, and consider your personal tolerance for latency, jitter, and interruption."
);

const qs = <T extends Element>(selector: string, root: ParentNode = document): T => {
  const el = root.querySelector(selector);
  if (!el) throw new Error(`Missing element: ${selector}`);
  return el as T;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function formatNumber(n: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(n);
}

function buildTokenBoundaries(text: string, avgCharsPerToken: number): number[] {
  const boundaries: number[] = [];
  const minChars = Math.max(1, Math.floor(avgCharsPerToken * 0.5));
  const maxChars = Math.max(minChars + 1, Math.ceil(avgCharsPerToken * 1.5));
  let i = 0;
  while (i < text.length) {
    const remaining = text.length - i;
    const span = clamp(Math.floor(minChars + Math.random() * (maxChars - minChars + 1)), 1, remaining);
    i += span;
    boundaries.push(i);
  }
  return boundaries;
}

function computeSchedule(settings: Settings, tokenCount: number): number[] {
  // Return delays (ms) for each token emission, including initial latency
  const { tokensPerSecond, latencyMs, variability } = settings;
  const baseInterval = tokensPerSecond <= 0 ? 1000 : 1000 / tokensPerSecond;
  const delays: number[] = [];
  let acc = latencyMs;
  for (let t = 0; t < tokenCount; t++) {
    const jitter = (Math.random() * 2 - 1) * variability * baseInterval;
    const interval = clamp(baseInterval + jitter, baseInterval * (1 - variability), baseInterval * (1 + variability));
    acc += interval;
    delays.push(acc);
  }
  return delays;
}

function createApp() {
  const app = qs<HTMLDivElement>('#app');
  app.innerHTML = [
    '<div class="container">',
      '<div class="header">',
        '<div class="title">LLM Tokens/sec Visualizer</div>',
        '<div class="badges">',
          '<span class="badge">No libraries</span>',
          '<span class="badge">TypeScript + DOM</span>',
          '<span class="badge">localhost:8001</span>',
        '</div>',
      '</div>',
      '<div class="grid" style="margin-top:16px">',
        '<div class="card">',
          '<div class="section-title">Controls</div>',
          '<div class="controls">',
            '<div class="row">',
              '<label for="tps">Tokens per second</label>',
              '<input id="tps" type="range" min="0.5" max="200" step="0.5" value="20" />',
              '<div class="hint" id="tpsValue"></div>',
            '</div>',
            '<div class="row">',
              '<label for="cpt">Average characters per token</label>',
              '<input id="cpt" type="range" min="1" max="8" step="0.1" value="3.5" />',
              '<div class="hint" id="cptValue"></div>',
            '</div>',
            '<div class="row">',
              '<label for="latency">Initial latency (ms)</label>',
              '<input id="latency" type="range" min="0" max="2000" step="10" value="200" />',
              '<div class="hint" id="latencyValue"></div>',
            '</div>',
            '<div class="row">',
              '<label for="variability">Jitter</label>',
              '<input id="variability" type="range" min="0" max="1" step="0.01" value="0.15" />',
              '<div class="hint" id="variabilityValue"></div>',
            '</div>',
            '<div class="row">',
              '<label for="text">Sample text (streamed)</label>',
              `<textarea id="text" class="textarea">${defaultText}</textarea>`,
            '</div>',
            '<div class="actions">',
              '<button id="start" class="button primary">Start</button>',
              '<button id="stop" class="button danger" disabled>Stop</button>',
              '<button id="reset" class="button">Reset</button>',
            '</div>',
            '<div class="stats">',
              '<div class="stat"><div class="label">Observed TPS</div><div class="value" id="obsTps">0</div></div>',
              '<div class="stat"><div class="label">Tokens Emitted</div><div class="value" id="tokCount">0</div></div>',
              '<div class="stat"><div class="label">Elapsed</div><div class="value" id="elapsed">0 ms</div></div>',
            '</div>',
          '</div>',
        '</div>',
        '<div class="output card">',
          '<div class="output-header">',
            '<div class="section-title" style="margin:0">Streaming Output</div>',
            '<div class="hint">Simulated tokenization and timing</div>',
          '</div>',
          '<div id="out" class="output-body"></div>',
        '</div>',
      '</div>',
    '</div>'
  ].join('');

  const tpsEl = qs<HTMLInputElement>('#tps', app);
  const cptEl = qs<HTMLInputElement>('#cpt', app);
  const latencyEl = qs<HTMLInputElement>('#latency', app);
  const variabilityEl = qs<HTMLInputElement>('#variability', app);
  const textEl = qs<HTMLTextAreaElement>('#text', app);
  const startBtn = qs<HTMLButtonElement>('#start', app);
  const stopBtn = qs<HTMLButtonElement>('#stop', app);
  const resetBtn = qs<HTMLButtonElement>('#reset', app);
  const tpsVal = qs<HTMLDivElement>('#tpsValue', app);
  const cptVal = qs<HTMLDivElement>('#cptValue', app);
  const latVal = qs<HTMLDivElement>('#latencyValue', app);
  const varVal = qs<HTMLDivElement>('#variabilityValue', app);
  const outEl = qs<HTMLDivElement>('#out', app);
  const obsTpsEl = qs<HTMLDivElement>('#obsTps', app);
  const tokCountEl = qs<HTMLDivElement>('#tokCount', app);
  const elapsedEl = qs<HTMLDivElement>('#elapsed', app);

  const state: GenerationState = {
    isGenerating: false,
    requestAbortController: null,
    startTimestampMs: null,
    generatedTokenCount: 0,
    currentCharIndex: 0,
    tokenBoundaries: []
  };

  function readSettings(): Settings {
    return {
      tokensPerSecond: parseFloat(tpsEl.value),
      charsPerToken: parseFloat(cptEl.value),
      latencyMs: parseInt(latencyEl.value, 10),
      variability: parseFloat(variabilityEl.value),
      text: textEl.value
    };
  }

  function updateLabels(): void {
    const s = readSettings();
    tpsVal.textContent = `${formatNumber(s.tokensPerSecond)} tok/s`;
    cptVal.textContent = `${formatNumber(s.charsPerToken)} chars/token`;
    latVal.textContent = `${formatNumber(s.latencyMs)} ms`;
    varVal.textContent = `${formatNumber(s.variability * 100)}% jitter`;
  }

  function setButtons(running: boolean): void {
    startBtn.disabled = running;
    stopBtn.disabled = !running;
  }

  function resetOutput(): void {
    state.generatedTokenCount = 0;
    state.currentCharIndex = 0;
    state.startTimestampMs = null;
    outEl.textContent = '';
    obsTpsEl.textContent = '0';
    tokCountEl.textContent = '0';
    elapsedEl.textContent = '0 ms';
  }

  function renderCursor(): void {
    const cursor = '<span class="cursor">&nbsp;</span>';
    const text = readSettings().text;
    const shown = text.slice(0, state.currentCharIndex);
    outEl.innerHTML = shown.replace(/</g, '&lt;').replace(/>/g, '&gt;') + cursor;
  }

  function updateStats(): void {
    tokCountEl.textContent = String(state.generatedTokenCount);
    if (state.startTimestampMs) {
      const elapsed = performance.now() - state.startTimestampMs;
      elapsedEl.textContent = `${formatNumber(elapsed)} ms`;
      const tps = elapsed > 0 ? state.generatedTokenCount / (elapsed / 1000) : 0;
      obsTpsEl.textContent = formatNumber(tps);
    }
  }

  function stopGeneration(): void {
    if (!state.isGenerating) return;
    state.isGenerating = false;
    if (state.requestAbortController) {
      state.requestAbortController.abort();
      state.requestAbortController = null;
    }
    setButtons(false);
  }

  function startGeneration(): void {
    stopGeneration();
    resetOutput();

    const s = readSettings();
    state.tokenBoundaries = buildTokenBoundaries(s.text, s.charsPerToken);
    const schedule = computeSchedule(s, state.tokenBoundaries.length);

    state.isGenerating = true;
    state.startTimestampMs = performance.now();
    state.requestAbortController = new AbortController();
    setButtons(true);
    renderCursor();

    const emitToken = (tokenIndex: number) => {
      if (!state.isGenerating || state.requestAbortController?.signal.aborted) return;
      if (tokenIndex >= state.tokenBoundaries.length) {
        stopGeneration();
        renderCursor();
        return;
      }
      state.currentCharIndex = state.tokenBoundaries[tokenIndex];
      state.generatedTokenCount = tokenIndex + 1;
      renderCursor();
      updateStats();
    };

    const start = performance.now();
    schedule.forEach((dueMs, i) => {
      const delay = Math.max(0, dueMs - (performance.now() - start));
      const id = setTimeout(() => emitToken(i), delay);
      state.requestAbortController?.signal.addEventListener('abort', () => clearTimeout(id));
    });
  }

  // Bindings
  [tpsEl, cptEl, latencyEl, variabilityEl].forEach(el => {
    el.addEventListener('input', updateLabels);
  });
  textEl.addEventListener('input', () => {/* keep state lazy */});
  startBtn.addEventListener('click', startGeneration);
  stopBtn.addEventListener('click', stopGeneration);
  resetBtn.addEventListener('click', () => { stopGeneration(); resetOutput(); renderCursor(); });

  updateLabels();
  renderCursor();
}

createApp();


