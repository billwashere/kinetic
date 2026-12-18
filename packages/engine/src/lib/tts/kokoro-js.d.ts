// kokoro-js publishes its types only through package.json "exports", which this package's
// `module: commonjs` (node10) resolution does not read, so `import('kokoro-js')` fails with TS2307
// under both tsc and ts-node. Point the module at its bundled declarations instead. Types only:
// at runtime Node resolves `kokoro-js` through its exports map as before.
declare module 'kokoro-js' {
  export * from 'kokoro-js/types/kokoro';
}
