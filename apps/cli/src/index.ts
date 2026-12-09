import {
  cmdAudit,
  cmdConfig,
  cmdExportTxt,
  cmdHealth,
  cmdInspect,
  cmdPatch,
  cmdReplaceSnippets,
  cmdRevertParas,
  cmdRewrite,
  cmdScan,
  type ParsedCliArgs,
} from './commands.js';
import { redactSecret, resolveConfig } from './config.js';
import { pathToFileURL } from 'node:url';

const VALUE_FLAGS = new Set([
  'config',
  'transport',
  'url',
  'mode',
  'target',
  'attempt',
  'max-chars',
  'paras',
  'range',
  'out',
  'entities',
  'source-ref',
  'repair-notes',
  'edits',
  'orig',
  'new',
  'prev-context',
  'fidelity-mode',
  'lora2-gate-mode',
  'save-scan-json',
  'prev-scan-json',
  'from',
  'query',
  'context',
  'scan-json',
  'title',
  'concurrency',
]);

const MULTI_FLAGS = new Set(['query']);

const BOOL_FLAGS = new Set([
  'allow-long',
  'force-single',
  'allow-insecure-http',
  'json',
  'lock-facts',
  'mild',
  'force-engine',
  'no-guard',
  'no-auto-fix',
  'force-section',
  'rescan',
  'toc',
  'split',
  'no-indent',
  'no-blank-line',
  'no-volume-title',
  'no-book-header',
  'crlf',
  'bom',
  'help',
]);

const SUBCOMMANDS = new Set([
  'config',
  'health',
  'scan',
  'patch',
  'rewrite',
  'replace-snippets',
  'audit',
  'revert-paras',
  'inspect',
  'export-txt',
]);

const HELP_TEXT: Record<string, string> = {
  root: [
    'usage: inkwash_cli.mjs <command> [options]',
    '',
    '单章小说去 AI 味诊断、精修与保真审计 CLI（复用 @inkwash/core 单一事实源）',
    '',
    'commands:',
    '  config            查看当前生效配置与鉴权状态（自动脱敏）',
    '  health            探测服务端可用性与当前在线模型版本',
    '  scan              扫描单章 AI 味并给出段落问题点、物理指纹与路由建议',
    '  patch             仅对指定段号调用局部精修并拼回原文（三探针守卫）',
    '  rewrite           整章去味或区段整洗（--paras，区间外绿段逐字不动）',
    '  replace-snippets  在指定段内做精确子串替换（支持跨段自动对齐）',
    '  audit             对照原稿执行保真核验（支持 --rescan 与绿段退化对比）',
    '  revert-paras      从基准稿字节级复原指定退化段落',
    '  inspect           按需读取编号段落、长章目录或关键词检索',
    '  export-txt        导出单章或目录全本为干净小说 TXT（默认首行缩进+空行）',
    '',
    '通用参数：--config, --transport direct|gateway, --url, --mode, --target, --attempt, --max-chars, --allow-long, --force-single, --allow-insecure-http, --json',
  ].join('\n'),
  scan: 'usage: inkwash_cli.mjs scan <file...> [--concurrency N] [--attempt N] [--save-scan-json PATH] [--prev-scan-json PATH] [--json]',
  patch:
    'usage: inkwash_cli.mjs patch <file> --paras 3,7-9 [--out OUT] [--entities LIST] [--source-ref FILE] [--lock-facts] [--repair-notes TEXT] [--mild] [--force-engine] [--no-guard] [--json]',
  rewrite:
    'usage: inkwash_cli.mjs rewrite <file> [--paras 34-52] [--force-section] [--out OUT] [--prev-context FILE] [--entities LIST] [--fidelity-mode preserve|reconstruct] [--lora2-gate-mode soft|audit_only|hard] [--save-scan-json PATH] [--force-engine] [--no-guard] [--json]',
  'replace-snippets':
    'usage: inkwash_cli.mjs replace-snippets <file> --edits JSON_OR_@FILE [--orig FILE] [--entities LIST] [--out OUT] [--json]',
  audit:
    'usage: inkwash_cli.mjs audit --orig FILE --new FILE [--entities LIST] [--rescan] [--attempt N] [--prev-scan-json PATH] [--save-scan-json PATH] [--json]',
  'revert-paras':
    'usage: inkwash_cli.mjs revert-paras <file> --from BASE_FILE --paras 12,18 [--out OUT] [--json]',
  inspect:
    'usage: inkwash_cli.mjs inspect <file> [--paras 1-10] [--query WORD] [--context 1] [--toc] [--scan-json PATH] [--json]',
  'export-txt':
    'usage: inkwash_cli.mjs export-txt <file_or_dir...> [--out PATH] [--title BOOK] [--split] [--no-indent] [--no-blank-line] [--no-volume-title] [--no-book-header] [--crlf] [--bom] [--json]',
  config: 'usage: inkwash_cli.mjs config [--config PATH] [--json]',
  health: 'usage: inkwash_cli.mjs health [--config PATH] [--json]',
};

export function parseArgv(argv: readonly string[]): ParsedCliArgs {
  let command = '';
  const positionals: string[] = [];
  const flags: Record<string, string | boolean | string[]> = {};

  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i]!;
    if (tok === '-h' || tok === '--help') {
      flags.help = true;
      continue;
    }
    if (tok.startsWith('--') && tok.length > 2) {
      const eq = tok.indexOf('=');
      const rawKey = eq >= 0 ? tok.slice(2, eq) : tok.slice(2);
      const inlineVal = eq >= 0 ? tok.slice(eq + 1) : undefined;
      if (BOOL_FLAGS.has(rawKey)) {
        flags[rawKey] = true;
        continue;
      }
      if (VALUE_FLAGS.has(rawKey)) {
        const val = inlineVal !== undefined ? inlineVal : argv[++i];
        if (val === undefined) throw new Error(`参数 --${rawKey} 缺少值`);
        if (MULTI_FLAGS.has(rawKey)) {
          const prev = Array.isArray(flags[rawKey]) ? flags[rawKey] : [];
          prev.push(val);
          flags[rawKey] = prev;
        } else {
          flags[rawKey] = val;
        }
        continue;
      }
      throw new Error(`未知参数: --${rawKey}`);
    }
    if (!command && SUBCOMMANDS.has(tok)) {
      command = tok;
    } else {
      positionals.push(tok);
    }
  }
  return { command, positionals, flags };
}

export async function runCli(argv: readonly string[]): Promise<number> {
  let parsed: ParsedCliArgs;
  try {
    parsed = parseArgv(argv);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[ERROR] ${msg}\n`);
    return 1;
  }

  if (parsed.flags.help || !parsed.command) {
    const key = parsed.command && HELP_TEXT[parsed.command] ? parsed.command : 'root';
    process.stdout.write(`${HELP_TEXT[key]}\n`);
    return parsed.flags.help ? 0 : 2;
  }

  const maxCharsRaw = parsed.flags['max-chars'];
  const cliOverrides: Record<string, unknown> = {
    transport: parsed.flags.transport,
    base_url: parsed.flags.url,
    inkwash_mode: parsed.flags.mode,
    target_level: parsed.flags.target,
    single_chapter_max_chars:
      typeof maxCharsRaw === 'string' ? Number.parseInt(maxCharsRaw, 10) : undefined,
    allow_insecure_http: parsed.flags['allow-insecure-http'] ? true : undefined,
  };
  const configPath = typeof parsed.flags.config === 'string' ? parsed.flags.config : undefined;

  try {
    const { cfg, meta } = resolveConfig({ configPath, cliOverrides });
    switch (parsed.command) {
      case 'config':
        return cmdConfig(parsed, cfg, meta);
      case 'health':
        return await cmdHealth(parsed, cfg, meta);
      case 'scan':
        return await cmdScan(parsed, cfg, meta);
      case 'patch':
        return await cmdPatch(parsed, cfg, meta);
      case 'rewrite':
        return await cmdRewrite(parsed, cfg, meta);
      case 'replace-snippets':
        return cmdReplaceSnippets(parsed, cfg, meta);
      case 'audit':
        return await cmdAudit(parsed, cfg, meta);
      case 'revert-paras':
        return cmdRevertParas(parsed, cfg, meta);
      case 'inspect':
        return cmdInspect(parsed, cfg, meta);
      case 'export-txt':
        return cmdExportTxt(parsed, cfg, meta);
      default:
        throw new Error(`未知子命令: ${parsed.command}`);
    }
  } catch (err) {
    let secret = '';
    try {
      const { meta } = resolveConfig({ configPath, cliOverrides });
      secret = meta._api_key_secret;
    } catch {
      // ignore
    }
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg = redactSecret(rawMsg, secret);
    if (parsed.flags.json === true) {
      process.stdout.write(`${JSON.stringify({ error: safeMsg })}\n`);
    } else {
      process.stderr.write(`[ERROR] ${safeMsg}\n`);
    }
    return 1;
  }
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  void runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
