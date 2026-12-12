// wrangler.jsonc の rules で、*.md は文字列（Text モジュール）として取り込む
declare module "*.md" {
  const content: string;
  export default content;
}
