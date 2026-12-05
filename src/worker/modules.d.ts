// YAML files are bundled as text modules by wrangler (see [[rules]] in wrangler.toml)
declare module '*.yml' {
  const content: string;
  export default content;
}
