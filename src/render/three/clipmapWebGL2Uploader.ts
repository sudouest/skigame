import * as THREE from 'three';
import type { GraphicsUtils } from './graphicsUtils';

export interface ClipmapUploaderBuffers {
  readonly texSize: number;
  readonly layers: number;
  readonly heightData: Float32Array;
  readonly normalMaskData: Uint8Array;
  readonly albedoData: Uint8Array;
  readonly flowElevData: Uint8Array;
}

/**
 * Owns the 4 toroidal `DataArrayTexture`s and hoisted WebGL2 `gl.texSubImage3D` upload batching
 * for `ClipmapDataStore` (`needsUpdate = true` before `initTexture`, context-loss guards).
 */
export class ClipmapWebGL2Uploader {
  readonly heightTex: THREE.DataArrayTexture;
  readonly normalMaskTex: THREE.DataArrayTexture;
  readonly albedoTex: THREE.DataArrayTexture;
  readonly flowElevTex: THREE.DataArrayTexture;
  readonly scratchFloatUpload: Float32Array;

  private readonly texSize: number;
  private readonly texMask: number;
  private readonly layerTexels: number;
  private readonly heightData: Float32Array;
  private readonly normalMaskData: Uint8Array;
  private readonly albedoData: Uint8Array;
  private readonly flowElevData: Uint8Array;
  private readonly scratchRgbaUpload: Uint8Array;

  private gpuInitialized = false;
  private glBatchDepth = 0;
  private glBatchStarted = false;
  private glBatchGl: WebGL2RenderingContext | null = null;
  private glBatchPrevBinding: WebGLTexture | null = null;
  private glBatchBoundHandle: WebGLTexture | null = null;
  private glBatchHeightHandle: WebGLTexture | null = null;
  private glBatchNmHandle: WebGLTexture | null = null;
  private glBatchAlbHandle: WebGLTexture | null = null;
  private glBatchFeHandle: WebGLTexture | null = null;

  private _gpuUploadCount = 0;
  private _fullUploadCount = 0;
  private _dirtyStripUploadCount = 0;

  constructor(gfx: GraphicsUtils, buffers: ClipmapUploaderBuffers) {
    this.texSize = buffers.texSize;
    this.texMask = buffers.texSize - 1;
    this.layerTexels = buffers.texSize * buffers.texSize;
    this.heightData = buffers.heightData;
    this.normalMaskData = buffers.normalMaskData;
    this.albedoData = buffers.albedoData;
    this.flowElevData = buffers.flowElevData;
    this.scratchFloatUpload = new Float32Array(this.layerTexels);
    this.scratchRgbaUpload = new Uint8Array(this.layerTexels * 4);

    const makeArrayTex = (
      data: Float32Array | Uint8Array,
      name: string,
      format: THREE.PixelFormat,
      type: THREE.TextureDataType,
      filter: THREE.MagnificationTextureFilter,
      wrap: THREE.Wrapping,
      colorSpace: THREE.ColorSpace,
    ): THREE.DataArrayTexture => {
      const tex = new THREE.DataArrayTexture(data, buffers.texSize, buffers.texSize, buffers.layers);
      tex.name = name;
      tex.format = format;
      tex.type = type;
      tex.minFilter = filter;
      tex.magFilter = filter;
      tex.wrapS = wrap;
      tex.wrapT = wrap;
      tex.generateMipmaps = false;
      tex.colorSpace = colorSpace;
      tex.unpackAlignment = 1;
      gfx.markAsCache(tex, name);
      return tex;
    };

    this.heightTex = makeArrayTex(this.heightData, 'ClipmapHeightArrayTex', THREE.RedFormat, THREE.FloatType, THREE.NearestFilter, THREE.ClampToEdgeWrapping, THREE.NoColorSpace);
    this.normalMaskTex = makeArrayTex(this.normalMaskData, 'ClipmapNormalMaskArrayTex', THREE.RGBAFormat, THREE.UnsignedByteType, THREE.LinearFilter, THREE.RepeatWrapping, THREE.NoColorSpace);
    this.albedoTex = makeArrayTex(this.albedoData, 'ClipmapAlbedoArrayTex', THREE.RGBAFormat, THREE.UnsignedByteType, THREE.LinearFilter, THREE.RepeatWrapping, THREE.SRGBColorSpace);
    this.flowElevTex = makeArrayTex(this.flowElevData, 'ClipmapFlowElevArrayTex', THREE.RGBAFormat, THREE.UnsignedByteType, THREE.LinearFilter, THREE.RepeatWrapping, THREE.NoColorSpace);
  }

  get isGpuInitialized(): boolean {
    return this.gpuInitialized;
  }

  get gpuUploadCount(): number {
    return this._gpuUploadCount;
  }

  get fullUploadCount(): number {
    return this._fullUploadCount;
  }

  get dirtyStripUploadCount(): number {
    return this._dirtyStripUploadCount;
  }

  handleContextRestored(renderer: THREE.WebGLRenderer | null): void {
    this.resetBatchState();
    this.gpuInitialized = false;
    if (renderer) {
      this.ensureInitialized(renderer);
    }
  }

  ensureInitialized(renderer: THREE.WebGLRenderer | null): void {
    if (!renderer || this.gpuInitialized) return;
    const textures = [this.heightTex, this.normalMaskTex, this.albedoTex, this.flowElevTex];
    for (let i = 0; i < textures.length; i++) {
      const tex = textures[i]!;
      tex.needsUpdate = true;
      renderer.initTexture(tex);
    }
    this.gpuInitialized = true;
    this._fullUploadCount++;
    this._gpuUploadCount += 4;
  }

  beginBatch(): void {
    this.glBatchDepth++;
  }

  endBatch(): void {
    if (this.glBatchDepth > 0) this.glBatchDepth--;
    if (this.glBatchDepth === 0) this.resetBatchState();
  }

  uploadToroidalRect(
    renderer: THREE.WebGLRenderer | null,
    layer: number,
    tx0: number,
    tz0: number,
    w: number,
    h: number,
    heightOnly: boolean,
  ): void {
    const texSize = this.texSize;
    const cw = Math.min(texSize, Math.max(0, w));
    const ch = Math.min(texSize, Math.max(0, h));
    if (cw === 0 || ch === 0) return;

    this._dirtyStripUploadCount++;
    if (!renderer) return;

    const standalone = this.glBatchDepth === 0;
    if (standalone) this.beginBatch();
    try {
      const gl = this.ensureBatch(renderer, heightOnly);
      if (!gl) return;

      const modX = cw === texSize ? 0 : (tx0 | 0) & this.texMask;
      const w1 = cw === texSize ? texSize : Math.min(cw, texSize - modX);
      const w2 = cw - w1;
      const modZ = ch === texSize ? 0 : (tz0 | 0) & this.texMask;
      const h1 = ch === texSize ? texSize : Math.min(ch, texSize - modZ);
      const h2 = ch - h1;

      this.uploadSubRects(gl, this.glBatchHeightHandle!, this.heightData, 1, gl.RED, gl.FLOAT, this.scratchFloatUpload, layer, modX, w1, w2, modZ, h1, h2);
      if (!heightOnly) {
        this.uploadSubRects(gl, this.glBatchNmHandle!, this.normalMaskData, 4, gl.RGBA, gl.UNSIGNED_BYTE, this.scratchRgbaUpload, layer, modX, w1, w2, modZ, h1, h2);
        this.uploadSubRects(gl, this.glBatchAlbHandle!, this.albedoData, 4, gl.RGBA, gl.UNSIGNED_BYTE, this.scratchRgbaUpload, layer, modX, w1, w2, modZ, h1, h2);
        this.uploadSubRects(gl, this.glBatchFeHandle!, this.flowElevData, 4, gl.RGBA, gl.UNSIGNED_BYTE, this.scratchRgbaUpload, layer, modX, w1, w2, modZ, h1, h2);
      }
    } finally {
      if (standalone) this.endBatch();
    }
  }

  private getWebGlTexHandle(renderer: THREE.WebGLRenderer, tex: THREE.Texture): WebGLTexture | null {
    return (renderer.properties.get(tex) as { __webglTexture?: WebGLTexture }).__webglTexture ?? null;
  }

  private resetBatchState(): void {
    if (!this.glBatchStarted) return;
    if (this.glBatchGl && !(typeof this.glBatchGl.isContextLost === 'function' && this.glBatchGl.isContextLost())) {
      this.glBatchGl.bindTexture(this.glBatchGl.TEXTURE_2D_ARRAY, this.glBatchPrevBinding);
    }
    this.glBatchStarted = false;
    this.glBatchGl = null;
    this.glBatchPrevBinding = null;
    this.glBatchBoundHandle = null;
    this.glBatchHeightHandle = null;
    this.glBatchNmHandle = null;
    this.glBatchAlbHandle = null;
    this.glBatchFeHandle = null;
  }

  private ensureBatch(renderer: THREE.WebGLRenderer, heightOnly: boolean): WebGL2RenderingContext | null {
    const gl = renderer.getContext() as WebGL2RenderingContext | null;
    if (!gl || typeof gl.texSubImage3D !== 'function') return null;
    if (typeof gl.isContextLost === 'function' && gl.isContextLost()) return null;

    if (
      this.glBatchStarted &&
      this.glBatchGl === gl &&
      this.glBatchHeightHandle &&
      (heightOnly || (this.glBatchNmHandle && this.glBatchAlbHandle && this.glBatchFeHandle))
    ) {
      return gl;
    }
    if (!this.gpuInitialized) {
      this.resetBatchState();
      this.ensureInitialized(renderer);
      return null;
    }

    const hHandle = this.getWebGlTexHandle(renderer, this.heightTex);
    const nmHandle = this.getWebGlTexHandle(renderer, this.normalMaskTex);
    const albHandle = this.getWebGlTexHandle(renderer, this.albedoTex);
    const feHandle = this.getWebGlTexHandle(renderer, this.flowElevTex);
    if (!hHandle || (!heightOnly && (!nmHandle || !albHandle || !feHandle))) {
      this.resetBatchState();
      this.gpuInitialized = false;
      this.ensureInitialized(renderer);
      return null;
    }

    if (!this.glBatchStarted) {
      this.glBatchGl = gl;
      this.glBatchPrevBinding = gl.getParameter(gl.TEXTURE_BINDING_2D_ARRAY) as WebGLTexture | null;
      this.glBatchBoundHandle = this.glBatchPrevBinding;
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
      gl.pixelStorei(gl.UNPACK_IMAGE_HEIGHT, 0);
      gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
      gl.pixelStorei(gl.UNPACK_SKIP_IMAGES, 0);
      this.glBatchStarted = true;
    }
    this.glBatchHeightHandle = hHandle;
    this.glBatchNmHandle = nmHandle;
    this.glBatchAlbHandle = albHandle;
    this.glBatchFeHandle = feHandle;
    return gl;
  }

  private uploadSubRects(
    gl: WebGL2RenderingContext,
    handle: WebGLTexture,
    mirror: Float32Array | Uint8Array,
    components: 1 | 4,
    glFormat: number,
    glType: number,
    scratch: Float32Array | Uint8Array,
    layer: number,
    modX: number,
    w1: number,
    w2: number,
    modZ: number,
    h1: number,
    h2: number,
  ): void {
    if (this.glBatchBoundHandle !== handle) {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, handle);
      this.glBatchBoundHandle = handle;
    }
    const texSize = this.texSize;
    const layerBase = layer * this.layerTexels * components;
    const rowStride = texSize * components;

    for (let zi = 0; zi < 2; zi++) {
      const dstZ = zi === 0 ? modZ : 0;
      const subH = zi === 0 ? h1 : h2;
      if (subH <= 0) continue;
      for (let xi = 0; xi < 2; xi++) {
        const dstX = xi === 0 ? modX : 0;
        const subW = xi === 0 ? w1 : w2;
        if (subW <= 0) continue;
        let view: ArrayBufferView;
        if (subW === texSize) {
          const srcStart = layerBase + dstZ * rowStride;
          view = mirror.subarray(srcStart, srcStart + rowStride * subH);
        } else {
          const rowElems = subW * components;
          for (let r = 0; r < subH; r++) {
            const srcOff = layerBase + (dstZ + r) * rowStride + dstX * components;
            const dstOff = r * rowElems;
            for (let k = 0; k < rowElems; k++) {
              scratch[dstOff + k] = mirror[srcOff + k]!;
            }
          }
          view = scratch.subarray(0, rowElems * subH);
        }
        gl.texSubImage3D(
          gl.TEXTURE_2D_ARRAY,
          0,
          subW === texSize ? 0 : dstX,
          dstZ,
          layer,
          subW,
          subH,
          1,
          glFormat,
          glType,
          view,
          0,
        );
        this._gpuUploadCount++;
      }
    }
  }
}
