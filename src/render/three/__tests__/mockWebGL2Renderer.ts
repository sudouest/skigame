import type * as THREE from 'three';

export interface MockGlUploadCall {
  x: number;
  y: number;
  layer: number;
  w: number;
  h: number;
  format: number;
  type: number;
  srcOffset: number;
}

export function createMockWebGL2Renderer(): {
  renderer: THREE.WebGLRenderer;
  initCalls: Array<{ tex: THREE.Texture; versionAtInit: number }>;
  subUploads: MockGlUploadCall[];
  pixelStoreCalls: Array<[number, number]>;
  clearProps(): void;
} {
  const initCalls: Array<{ tex: THREE.Texture; versionAtInit: number }> = [];
  const subUploads: MockGlUploadCall[] = [];
  const pixelStoreCalls: Array<[number, number]> = [];
  const propsMap = new WeakMap<object, Record<string, unknown>>();
  let nextHandleId = 1;
  let boundArrayTex: unknown = { id: 999, sentinel: true };

  const gl = {
    TEXTURE_2D_ARRAY: 0x8c1a,
    TEXTURE_BINDING_2D_ARRAY: 0x8c1d,
    UNPACK_ALIGNMENT: 0x0cf5,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    UNPACK_ROW_LENGTH: 0x0cf2,
    UNPACK_IMAGE_HEIGHT: 0x806e,
    UNPACK_SKIP_PIXELS: 0x0cf4,
    UNPACK_SKIP_ROWS: 0x0cf3,
    UNPACK_SKIP_IMAGES: 0x806d,
    RED: 0x1903,
    RGBA: 0x1908,
    FLOAT: 0x1406,
    UNSIGNED_BYTE: 0x1401,
    getParameter(pname: number): unknown {
      if (pname === 0x8c1d) return boundArrayTex;
      return null;
    },
    pixelStorei(pname: number, param: number): void {
      pixelStoreCalls.push([pname, param]);
    },
    bindTexture(_target: number, tex: unknown): void {
      boundArrayTex = tex;
    },
    texSubImage3D(
      _target: number,
      _level: number,
      x: number,
      y: number,
      layer: number,
      w: number,
      h: number,
      _depth: number,
      format: number,
      type: number,
      _srcData: ArrayBufferView,
      srcOffset = 0,
    ): void {
      subUploads.push({ x, y, layer, w, h, format, type, srcOffset });
    },
  };

  let propStore = propsMap;
  const renderer = {
    getContext: () => gl,
    properties: {
      get(obj: object): Record<string, unknown> {
        let p = propStore.get(obj);
        if (!p) {
          p = {};
          propStore.set(obj, p);
        }
        return p;
      },
    },
    initTexture(tex: THREE.Texture): void {
      initCalls.push({ tex, versionAtInit: tex.version });
      if (tex.version > 0) {
        const p = renderer.properties.get(tex) as Record<string, unknown>;
        p.__webglTexture = { id: nextHandleId++ };
      }
    },
  } as unknown as THREE.WebGLRenderer;

  return {
    renderer,
    initCalls,
    subUploads,
    pixelStoreCalls,
    clearProps(): void {
      propStore = new WeakMap<object, Record<string, unknown>>();
    },
  };
}
