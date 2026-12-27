import type {
  AudioBufferLike,
  AudioBufferSourceNodeLike,
  AudioContextLike,
  AudioContextStateLike,
  AudioNodeLike,
  AudioParamLike,
  BiquadFilterNodeLike,
  BiquadFilterTypeLike,
  ConvolverNodeLike,
  DynamicsCompressorNodeLike,
  GainNodeLike,
  OscillatorNodeLike,
  OscillatorTypeLike,
  StereoPannerNodeLike,
} from '../types';

export interface TargetAtTimeCall {
  readonly target: number;
  readonly startTime: number;
  readonly timeConstant: number;
}

export interface ValueAtTimeCall {
  readonly value: number;
  readonly startTime: number;
}

export interface RampCall {
  readonly kind: 'linear' | 'exponential';
  readonly value: number;
  readonly endTime: number;
}

export class MockAudioParam implements AudioParamLike {
  value: number;
  readonly setValueCalls: ValueAtTimeCall[] = [];
  readonly rampCalls: RampCall[] = [];
  readonly setTargetCalls: TargetAtTimeCall[] = [];
  cancelledCount = 0;

  constructor(initialValue = 0) {
    this.value = initialValue;
  }

  setValueAtTime(value: number, startTime: number): this {
    this.value = value;
    this.setValueCalls.push({ value, startTime });
    return this;
  }

  linearRampToValueAtTime(value: number, endTime: number): this {
    this.value = value;
    this.rampCalls.push({ kind: 'linear', value, endTime });
    return this;
  }

  exponentialRampToValueAtTime(value: number, endTime: number): this {
    this.value = value;
    this.rampCalls.push({ kind: 'exponential', value, endTime });
    return this;
  }

  setTargetAtTime(target: number, startTime: number, timeConstant: number): this {
    this.value = target;
    this.setTargetCalls.push({ target, startTime, timeConstant });
    return this;
  }

  cancelScheduledValues(_cancelTime: number): this {
    this.cancelledCount++;
    return this;
  }
}

export class MockAudioNode implements AudioNodeLike {
  readonly connections: Array<AudioNodeLike | AudioParamLike> = [];
  disconnected = false;

  connect(destination: AudioNodeLike | AudioParamLike): AudioNodeLike | AudioParamLike {
    this.connections.push(destination);
    return destination;
  }

  disconnect(): void {
    this.disconnected = true;
  }
}

export class MockGainNode extends MockAudioNode implements GainNodeLike {
  readonly gain = new MockAudioParam(1);
}

export class MockBiquadFilterNode extends MockAudioNode implements BiquadFilterNodeLike {
  type: BiquadFilterTypeLike = 'lowpass';
  readonly frequency = new MockAudioParam(350);
  readonly Q = new MockAudioParam(1);
  readonly gain = new MockAudioParam(0);
}

export class MockStereoPannerNode extends MockAudioNode implements StereoPannerNodeLike {
  readonly pan = new MockAudioParam(0);
}

export class MockOscillatorNode extends MockAudioNode implements OscillatorNodeLike {
  type: OscillatorTypeLike = 'sine';
  readonly frequency = new MockAudioParam(440);
  readonly detune = new MockAudioParam(0);
  onended: (() => void) | null = null;
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  stopCalls = 0;

  start(when = 0): void {
    this.startedAt = when;
  }

  stop(when = 0): void {
    this.stopCalls++;
    this.stoppedAt = when;
  }
}

export class MockAudioBuffer implements AudioBufferLike {
  readonly duration: number;
  private readonly channels: Float32Array[];

  constructor(
    readonly numberOfChannels: number,
    readonly length: number,
    readonly sampleRate: number,
  ) {
    this.duration = sampleRate > 0 ? length / sampleRate : 0;
    this.channels = [];
    for (let i = 0; i < Math.max(1, numberOfChannels); i++) {
      this.channels.push(new Float32Array(Math.max(1, length)));
    }
  }

  getChannelData(channel: number): Float32Array {
    return this.channels[channel] ?? this.channels[0]!;
  }
}

export class MockAudioBufferSourceNode extends MockAudioNode implements AudioBufferSourceNodeLike {
  buffer: AudioBufferLike | null = null;
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  readonly playbackRate = new MockAudioParam(1);
  onended: (() => void) | null = null;
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  stopCalls = 0;

  start(when = 0): void {
    this.startedAt = when;
  }

  stop(when = 0): void {
    this.stopCalls++;
    this.stoppedAt = when;
  }
}

export class MockConvolverNode extends MockAudioNode implements ConvolverNodeLike {
  buffer: AudioBufferLike | null = null;
  normalize = true;
}

export class MockDynamicsCompressorNode
  extends MockAudioNode
  implements DynamicsCompressorNodeLike
{
  readonly threshold = new MockAudioParam(-24);
  readonly knee = new MockAudioParam(30);
  readonly ratio = new MockAudioParam(12);
  readonly attack = new MockAudioParam(0.003);
  readonly release = new MockAudioParam(0.25);
}

export interface MockAudioContextOptions {
  readonly initialState?: AudioContextStateLike;
  readonly sampleRate?: number;
  readonly supportStereoPanner?: boolean;
  readonly supportCompressor?: boolean;
  readonly supportConvolver?: boolean;
  readonly failDecode?: boolean;
}

export class MockAudioContext implements AudioContextLike {
  state: AudioContextStateLike;
  currentTime = 0;
  readonly sampleRate: number;
  readonly destination = new MockAudioNode();
  onstatechange: (() => void) | null = null;

  readonly gains: MockGainNode[] = [];
  readonly filters: MockBiquadFilterNode[] = [];
  readonly panners: MockStereoPannerNode[] = [];
  readonly oscillators: MockOscillatorNode[] = [];
  readonly buffers: MockAudioBuffer[] = [];
  readonly bufferSources: MockAudioBufferSourceNode[] = [];
  readonly compressors: MockDynamicsCompressorNode[] = [];
  readonly convolvers: MockConvolverNode[] = [];

  resumeCalls = 0;
  suspendCalls = 0;
  closeCalls = 0;
  decodeCalls = 0;

  private readonly failDecode: boolean;
  createStereoPanner?: () => StereoPannerNodeLike;
  createDynamicsCompressor?: () => DynamicsCompressorNodeLike;
  createConvolver?: () => ConvolverNodeLike;

  constructor(options: MockAudioContextOptions = {}) {
    this.state = options.initialState ?? 'suspended';
    this.sampleRate = options.sampleRate ?? 44100;
    this.failDecode = Boolean(options.failDecode);

    if (options.supportStereoPanner !== false) {
      this.createStereoPanner = () => {
        const p = new MockStereoPannerNode();
        this.panners.push(p);
        return p;
      };
    }

    if (options.supportCompressor !== false) {
      this.createDynamicsCompressor = () => {
        const c = new MockDynamicsCompressorNode();
        this.compressors.push(c);
        return c;
      };
    }

    if (options.supportConvolver !== false) {
      this.createConvolver = () => {
        const c = new MockConvolverNode();
        this.convolvers.push(c);
        return c;
      };
    }
  }

  createGain(): MockGainNode {
    const g = new MockGainNode();
    this.gains.push(g);
    return g;
  }

  createBiquadFilter(): MockBiquadFilterNode {
    const f = new MockBiquadFilterNode();
    this.filters.push(f);
    return f;
  }

  createOscillator(): MockOscillatorNode {
    const o = new MockOscillatorNode();
    this.oscillators.push(o);
    return o;
  }

  createBuffer(numberOfChannels: number, length: number, sampleRate: number): MockAudioBuffer {
    const b = new MockAudioBuffer(numberOfChannels, length, sampleRate);
    this.buffers.push(b);
    return b;
  }

  createBufferSource(): MockAudioBufferSourceNode {
    const s = new MockAudioBufferSourceNode();
    this.bufferSources.push(s);
    return s;
  }

  async decodeAudioData(audioData: ArrayBuffer): Promise<AudioBufferLike> {
    this.decodeCalls++;
    if (this.failDecode) {
      throw new Error('Mock decodeAudioData failure');
    }
    const len = Math.max(64, audioData.byteLength || 1024);
    return new MockAudioBuffer(1, len, this.sampleRate);
  }

  async resume(): Promise<void> {
    this.resumeCalls++;
    if (this.state !== 'closed') {
      this.state = 'running';
    }
  }

  async suspend(): Promise<void> {
    this.suspendCalls++;
    if (this.state !== 'closed') {
      this.state = 'suspended';
    }
  }

  async close(): Promise<void> {
    this.closeCalls++;
    this.state = 'closed';
  }

  triggerStateChange(nextState: AudioContextStateLike): void {
    this.state = nextState;
    this.onstatechange?.();
  }
}
