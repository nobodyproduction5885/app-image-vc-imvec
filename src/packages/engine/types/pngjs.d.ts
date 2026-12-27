declare module 'pngjs' {
  interface PNGOptions {
    width?: number;
    height?: number;
    fill?: boolean;
    filterType?: number | number[];
  }

  class PNG {
    width: number;
    height: number;
    data: Buffer;

    constructor(options?: PNGOptions);

    pack(): NodeJS.ReadableStream;
    parse(data: Buffer, callback?: (error: Error | null, data: PNG) => void): PNG;

    static sync: {
      write(png: PNG, options?: PNGOptions): Buffer;
      read(buffer: Buffer): PNG;
    };
  }

  export { PNG, PNGOptions };
}
