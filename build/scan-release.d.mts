// build/scan-release.mjs 的类型声明（脚本本身保持纯 JS，便于 node 直接运行）。
export declare const MARKERS: readonly string[]
export declare function findMarkers(bytes: Uint8Array): string[]
export declare function scanPaths(paths: readonly string[]): Array<{ file: string; markers: string[] }>
