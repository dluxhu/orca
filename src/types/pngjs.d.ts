// pngjs ships no types; this is the part the badger tests use.
declare module 'pngjs' {
  export class PNG {
    static sync: { read(file: Uint8Array): PNG; write(png: PNG): Uint8Array }
    width: number
    height: number
    data: Uint8Array
    constructor(size: { width: number; height: number })
  }
}
