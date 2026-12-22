// Lets the Worker import a built widget as a string: `import html from "….html?raw"`.
// Vite (cf dev, cf build, cf deploy and the tests) turns the file into a
// string at build time. Declared here, rather than by adding Vite's whole
// "vite/client" types, so the Worker's code sees only this one thing.
declare module "*.html?raw" {
  const html: string;
  export default html;
}
