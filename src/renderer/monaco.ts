// Loaded on demand the first time a file opens, so the app starts as fast as before.
import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import CssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';

(self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
  getWorker(_id, label) {
    if (label === 'json') return new JsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker();
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new HtmlWorker();
    if (label === 'typescript' || label === 'javascript') return new TsWorker();
    return new EditorWorker();
  },
};

// The editor only colors and checks syntax; project-wide type errors would be noise without the project's setup.
monaco.languages.typescript.typescriptDefaults.setDiagnosticsOptions({ noSemanticValidation: true });
monaco.languages.typescript.javascriptDefaults.setDiagnosticsOptions({ noSemanticValidation: true });
monaco.languages.typescript.typescriptDefaults.setCompilerOptions({ jsx: monaco.languages.typescript.JsxEmit.Preserve, allowJs: true, target: monaco.languages.typescript.ScriptTarget.ESNext });

monaco.editor.defineTheme('hub', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#0b0c0e',
    'editor.lineHighlightBackground': '#15161a',
    'editorGutter.background': '#0b0c0e',
    'editorLineNumber.foreground': '#4a4d54',
    'editorLineNumber.activeForeground': '#a5a8ae',
    'diffEditor.insertedTextBackground': '#74d39a22',
    'diffEditor.removedTextBackground': '#f0717822',
  },
});

export function languageFor(file: string): string {
  const ext = file.toLowerCase().split('.').pop() ?? '';
  const map: Record<string, string> = {
    ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
    js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
    json: 'json', jsonc: 'json', md: 'markdown', css: 'css', scss: 'scss', less: 'less',
    html: 'html', htm: 'html', xml: 'xml', svg: 'xml', yml: 'yaml', yaml: 'yaml',
    py: 'python', sql: 'sql', ps1: 'powershell', psm1: 'powershell', sh: 'shell', bash: 'shell',
    cs: 'csharp', java: 'java', kt: 'kotlin', go: 'go', rs: 'rust', php: 'php', rb: 'ruby',
    c: 'c', h: 'cpp', cpp: 'cpp', hpp: 'cpp', swift: 'swift', dart: 'dart', ini: 'ini', toml: 'ini',
    bat: 'bat', cmd: 'bat', dockerfile: 'dockerfile', vue: 'html', prisma: 'graphql', graphql: 'graphql',
  };
  if (/(^|[\\/])dockerfile$/i.test(file)) return 'dockerfile';
  return map[ext] ?? 'plaintext';
}

export { monaco };
