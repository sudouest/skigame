/// <reference types="vite/client" />

// TypeScript allows at most one '*' wildcard per ambient module pattern (TS5061),
// so match both `?format=` and `&format=` asset-downsample queries via trailing format suffix.
declare module '*format=webp' {
  const src: string;
  export default src;
}

declare module '*format=png' {
  const src: string;
  export default src;
}
