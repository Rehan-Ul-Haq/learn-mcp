// Lets the Worker import a skill's Markdown as a string: `import text from "….md?raw"`.
// Vite (cf dev, cf build, cf deploy and the tests) turns the file into a
// string at build time, as it does for the widgets (src/widgets/html.d.ts),
// so the skill ships inside the Worker and nothing is read at run time.
declare module "*.md?raw" {
  const markdown: string;
  export default markdown;
}
