import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {basename, extname, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {applyEdits, format as formatJson, parse} from 'jsonc-parser';
import {applyFixes} from 'markdownlint';
import {lint as lintMarkdown} from 'markdownlint/sync';
import cssLanguageService from 'vscode-css-languageservice';

const git = (...args) => execFileSync('git', args, {encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, windowsHide: true});
const root = git('rev-parse', '--show-toplevel').trim();
process.chdir(root);
const write = process.argv.includes('--write');
const refIndex = process.argv.indexOf('--ref');
const ref = refIndex === -1 ? undefined : process.argv[refIndex + 1];

function userSettingsPath() {
    if (process.env.VSCODE_USER_SETTINGS) return process.env.VSCODE_USER_SETTINGS;
    if (process.platform === 'win32') return join(process.env.APPDATA, 'Code', 'User', 'settings.json');
    if (process.platform === 'darwin')
        return join(homedir(), 'Library', 'Application Support', 'Code', 'User', 'settings.json');
    return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'Code', 'User', 'settings.json');
}

function readSettings() {
    const path = userSettingsPath();
    if (!existsSync(path)) throw new Error('找不到 VS Code 使用者 settings.json。可用 VSCODE_USER_SETTINGS 指定位置。');
    const errors = [];
    const settings = parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, ''), errors, {allowTrailingComma: true});
    if (errors.length || !settings) throw new Error('無法解析 VS Code 使用者 settings.json。');
    return settings;
}

function settingGroup(settings, language, prefix) {
    const effective = {...settings, ...settings['[' + language + ']']};
    return Object.fromEntries(
        Object.entries(effective)
            .filter(([key]) => key.startsWith(prefix))
            .map(([key, value]) => [key.slice(prefix.length), value])
    );
}

function loadPrettier() {
    const extensions = process.env.VSCODE_EXTENSIONS_DIR || join(homedir(), '.vscode', 'extensions');
    const extension =
        existsSync(extensions) &&
        readdirSync(extensions)
            .filter((name) => name.startsWith('esbenp.prettier-vscode-'))
            .sort((a, b) => b.localeCompare(a, 'en', {numeric: true}))[0];
    if (!extension) throw new Error('找不到 VS Code 的 Prettier 擴充套件。可用 VSCODE_EXTENSIONS_DIR 指定位置。');
    return createRequire(join(extensions, extension, 'package.json'))('prettier');
}

if (refIndex !== -1 && (!ref || !/^[a-f0-9]{40,64}$/u.test(ref) || write)) {
    throw new Error('--ref 需要 Git 提交雜湊，且不可搭配 --write。');
}

const settings = readSettings();
const prettier = loadPrettier();
const css = cssLanguageService.getCSSLanguageService();
const {TextDocument} = cssLanguageService;
const cssOptions = settingGroup(settings, 'css', 'css.');
css.configure({validate: cssOptions.validate !== false, lint: settingGroup(settings, 'css', 'css.lint.')});
const paths = [
    ...new Set(
        (ref
            ? git('ls-tree', '-r', '--name-only', '-z', ref)
            : git('ls-files', '-z', '--cached', '--others', '--exclude-standard')
        )
            .split('\0')
            .filter(Boolean)
    )
];
const sourceLanguages = {
    '.html': 'html',
    '.js': 'javascript',
    '.mjs': 'javascript',
    '.json': 'json',
    '.webmanifest': 'json'
};
let issues = 0;

function report(path, detail) {
    console.error(path + '  ' + detail);
    issues += 1;
}

async function formatFile(path, text) {
    const ext = extname(path);
    if (ext === '.md') {
        const lint = (value) => lintMarkdown({strings: {[path]: value}, config: settings['markdownlint.config']})[path];
        const result = write ? applyFixes(text, lint(text)) : text;
        for (const warning of lint(result))
            report(path, warning.lineNumber + ' ' + warning.ruleNames[0] + ' ' + warning.ruleDescription);
        return result;
    }
    if (ext === '.css') {
        const document = TextDocument.create(pathToFileURL(join(root, path)).href, 'css', 0, text);
        const stylesheet = css.parseStylesheet(document);
        if (cssOptions.validate !== false) {
            for (const warning of css.doValidation(document, stylesheet))
                report(path, warning.range.start.line + 1 + ' ' + warning.message);
        }
        const editor = settingGroup(settings, 'css', 'editor.');
        return TextDocument.applyEdits(
            document,
            css.format(document, undefined, {
                ...settingGroup(settings, 'css', 'css.format.'),
                tabSize: editor.tabSize,
                insertSpaces: editor.insertSpaces,
                insertFinalNewline: true
            })
        );
    }
    if (ext === '.jsonc') {
        const errors = [];
        parse(text, errors, {allowTrailingComma: true});
        if (errors.length) report(path, 'JSONC 語法錯誤。');
        const editor = settingGroup(settings, 'jsonc', 'editor.');
        return applyEdits(
            text,
            formatJson(text, undefined, {
                tabSize: editor.tabSize,
                insertSpaces: editor.insertSpaces,
                eol: '\n',
                insertFinalNewline: true
            })
        );
    }
    const language = sourceLanguages[ext];
    if (!language) return text;
    if (basename(path) === 'package-lock.json') {
        JSON.parse(text);
        return text;
    }
    if (language === 'javascript' && settingGroup(settings, language, 'javascript.')['validate.enable'] !== false) {
        const result = spawnSync(process.execPath, ['--check', '--input-type=module'], {
            input: text,
            encoding: 'utf8',
            windowsHide: true
        });
        if (result.error) throw result.error;
        if (result.status !== 0) report(path, result.stderr.trim());
    }
    const options = {...settingGroup(settings, language, 'prettier.'), filepath: path, endOfLine: 'lf'};
    if (ext === '.webmanifest') options.parser = 'json';
    return prettier.format(text, options);
}

for (const path of paths) {
    if (!ref && !existsSync(path)) continue;
    const original = ref ? git('show', ref + ':' + path) : readFileSync(path, 'utf8');
    if (original.includes('\0')) continue;
    const text = original.replace(/\r\n?/gu, '\n');
    try {
        const formatted = await formatFile(path, text);
        if (formatted === original) continue;
        if (write) writeFileSync(path, formatted);
        else report(path, '格式或 LF 換行需要修正。可執行 npm run format。');
    } catch (error) {
        report(path, error.message);
    }
}

if (issues) process.exitCode = 1;
else console.log(write ? '已套用 VS Code 全域格式並完成檢查。' : 'VS Code 全域 lint、格式與 LF 檢查通過。');
