// Lets a test import a source file as text: `import source from "../src/server.ts?raw"`.
declare module "*?raw" {
  const text: string;
  export default text;
}
