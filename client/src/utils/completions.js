/**
 * Per-language keyword/snippet completions and room-wide identifier completion source.
 */
import { snippetCompletion, completeAnyWord } from '@codemirror/autocomplete'

const snip = (label, template, detail = 'snippet') =>
  snippetCompletion(template, { label, type: 'keyword', detail })

const kw = (label, type = 'keyword') => ({ label, type })

const PYTHON_COMPLETIONS = [
  snip('def', 'def ${name}(${params}):\n    ${pass}', 'function'),
  snip('async def', 'async def ${name}(${params}):\n    ${return None}', 'async'),
  snip('class', 'class ${ClassName}:\n    def __init__(self${, params}):\n        ${pass}', 'class'),
  snip('for', 'for ${item} in ${iterable}:\n    ${pass}', 'loop'),
  snip('for range', 'for ${i} in range(${n}):\n    ${pass}', 'loop'),
  snip('while', 'while ${condition}:\n    ${pass}', 'loop'),
  snip('if', 'if ${condition}:\n    ${pass}', 'statement'),
  snip('if/else', 'if ${condition}:\n    ${pass}\nelse:\n    ${pass}', 'statement'),
  snip('elif', 'elif ${condition}:\n    ${pass}', 'statement'),
  snip('else', 'else:\n    ${pass}', 'statement'),
  snip('match', 'match ${subject}:\n    case ${pattern}:\n        ${pass}\n    case _:\n        ${pass}', 'statement'),
  snip('if __name__', 'if __name__ == "__main__":\n    ${main()}', 'entrypoint'),
  snip('with open', 'with open("${file}", "${r}") as ${f}:\n    ${content = f.read()}', 'statement'),
  snip('try/except', 'try:\n    ${pass}\nexcept ${Exception} as ${e}:\n    ${print(e)}', 'statement'),
  snip('try/finally', 'try:\n    ${pass}\nexcept ${Exception} as ${e}:\n    ${print(e)}\nfinally:\n    ${pass}', 'statement'),
  snip('import', 'import ${module}', 'import'),
  snip('from import', 'from ${module} import ${name}', 'import'),
  snip('return', 'return ${value}', 'statement'),
  snip('raise', 'raise ${ValueError}("${message}")', 'statement'),
  snip('lambda', 'lambda ${x}: ${x}', 'expression'),
  snip('f-string', 'f"${text} {${expr}}"', 'string'),
  snip('list comp', '[${x} for ${x} in ${iterable}]', 'comprehension'),
  snip('dict comp', '{${k}: ${v} for ${k}, ${v} in ${items}}', 'comprehension'),
  snip('print', 'print(${value})', 'statement'),
  snip('input', '${val} = input("${Prompt: }")', 'statement'),
  kw('len', 'function'),
  kw('range', 'function'),
  kw('enumerate', 'function'),
  kw('zip', 'function'),
  kw('sorted', 'function'),
  kw('isinstance', 'function'),
  kw('async'),
  kw('await'),
  kw('True', 'constant'),
  kw('False', 'constant'),
  kw('None', 'constant')
]

const JS_COMPLETIONS = [
  snip('console.log', 'console.log(${value});', 'statement'),
  snip('console.error', 'console.error(${err});', 'statement'),
  snip('const', 'const ${name} = ${value};', 'statement'),
  snip('let', 'let ${name} = ${value};', 'statement'),
  snip('return', 'return ${value};', 'statement'),
  snip('import', 'import { ${item} } from "${module}";', 'import'),
  snip('export default', 'export default function ${name}(${params}) {\n  ${}\n}', 'statement'),
  snip('function', 'function ${name}(${params}) {\n  ${}\n}', 'function'),
  snip('arrow function', 'const ${name} = (${params}) => {\n  ${}\n};', 'function'),
  snip('async function', 'async function ${name}(${params}) {\n  ${}\n}', 'async'),
  snip('fetch', 'const ${res} = await fetch("${url}");\nconst ${data} = await ${res}.json();', 'statement'),
  snip('map', '${arr}.map((${item}) => ${item})', 'array'),
  snip('filter', '${arr}.filter((${item}) => ${condition})', 'array'),
  snip('reduce', '${arr}.reduce((${acc}, ${item}) => ${acc}, ${0})', 'array'),
  snip('for', 'for (let ${i} = 0; ${i} < ${len}; ${i}++) {\n  ${}\n}', 'loop'),
  snip('for...of', 'for (const ${item} of ${iterable}) {\n  ${}\n}', 'loop'),
  snip('while', 'while (${condition}) {\n  ${}\n}', 'loop'),
  snip('if', 'if (${condition}) {\n  ${}\n}', 'statement'),
  snip('if/else', 'if (${condition}) {\n  ${}\n} else {\n  ${}\n}', 'statement'),
  snip('switch', 'switch (${key}) {\n  case ${value}:\n    ${}\n    break;\n  default:\n    ${}\n}', 'statement'),
  snip('try/catch', 'try {\n  ${}\n} catch (${err}) {\n  console.error(${err});\n}', 'statement'),
  snip('throw', 'throw new Error("${message}");', 'statement'),
  snip('class', 'class ${Name} {\n  constructor(${params}) {\n    ${}\n  }\n}', 'class'),
  snip('Promise', 'new Promise((resolve, reject) => {\n  ${}\n})', 'async'),
  snip('setTimeout', 'setTimeout(() => {\n  ${}\n}, ${1000});', 'timer'),
  snip('useState', 'const [${state}, set${State}] = useState(${initial});', 'react'),
  snip('useEffect', 'useEffect(() => {\n  ${}\n}, [${deps}]);', 'react'),
  kw('export'),
  kw('await'),
  kw('async'),
  kw('typeof'),
  kw('null', 'constant'),
  kw('undefined', 'constant')
]

const TS_COMPLETIONS = [
  ...JS_COMPLETIONS,
  snip('interface', 'interface ${Name} {\n  ${prop}: ${string};\n}', 'type'),
  snip('type', 'type ${Name} = ${string};', 'type'),
  snip('enum', 'enum ${Name} {\n  ${First} = "${FIRST}",\n}', 'type'),
  snip('generics', 'function ${identity}<${T}>(value: ${T}): ${T} {\n  return value;\n}', 'generic'),
  snip('Record', 'Record<${string}, ${unknown}>', 'utility'),
  kw('implements'),
  kw('readonly'),
  kw('keyof'),
  kw('as'),
  kw('unknown', 'type'),
  kw('never', 'type')
]

const GO_COMPLETIONS = [
  snip('func', 'func ${name}(${params}) ${error} {\n\t${}\n}', 'function'),
  snip('func main', 'func main() {\n\t${fmt.Println("Hello")}\n}', 'entrypoint'),
  snip('for range', 'for ${i}, ${v} := range ${items} {\n\t${}\n}', 'loop'),
  snip('for', 'for ${i} := 0; ${i} < ${n}; ${i}++ {\n\t${}\n}', 'loop'),
  snip('if err != nil', 'if err != nil {\n\treturn ${err}\n}', 'statement'),
  snip('if', 'if ${condition} {\n\t${}\n}', 'statement'),
  snip('if/else', 'if ${condition} {\n\t${}\n} else {\n\t${}\n}', 'statement'),
  snip('fmt.Println', 'fmt.Println(${value})', 'statement'),
  snip('fmt.Printf', 'fmt.Printf("${%v\\n}", ${value})', 'statement'),
  snip('struct', 'type ${Name} struct {\n\t${Field} ${string}\n}', 'type'),
  snip('interface', 'type ${Name} interface {\n\t${Method}() ${error}\n}', 'type'),
  snip('switch', 'switch ${expr} {\ncase ${val}:\n\t${}\ndefault:\n\t${}\n}', 'statement'),
  snip('select', 'select {\ncase ${msg} := <-${ch}:\n\t${}\ndefault:\n\t${}\n}', 'statement'),
  snip('goroutine', 'go func() {\n\t${}\n}()', 'concurrency'),
  snip('defer', 'defer ${fn()}', 'statement'),
  snip('return', 'return ${value}', 'statement'),
  kw('package'),
  kw('import'),
  kw('var'),
  kw('const'),
  kw('make', 'function'),
  kw('len', 'function'),
  kw('append', 'function'),
  kw('nil', 'constant'),
  kw('true', 'constant'),
  kw('false', 'constant'),
  kw('string', 'type'),
  kw('int', 'type'),
  kw('bool', 'type'),
  kw('error', 'type')
]

const RUST_COMPLETIONS = [
  snippetCompletion('fn main() {\n    ${println!("Hello, world!");}\n}', { label: 'fn main', type: 'keyword', detail: 'entrypoint', boost: 2 }),
  snip('fn', 'fn ${name}(${params}) -> ${()} {\n    ${}\n}', 'function'),
  snip('println!', 'println!("${{}}", ${value});', 'statement'),
  snip('format!', 'format!("${{}}", ${value})', 'macro'),
  snip('let mut', 'let mut ${name} = ${value};', 'statement'),
  snip('let', 'let ${name} = ${value};', 'statement'),
  snip('match', 'match ${expr} {\n    ${pattern} => ${expr},\n    _ => ${()},\n}', 'statement'),
  snip('impl', 'impl ${Type} {\n    pub fn ${new}() -> Self {\n        ${}\n    }\n}', 'impl'),
  snip('struct', 'struct ${Name} {\n    ${field}: ${String},\n}', 'type'),
  snip('enum', 'enum ${Name} {\n    ${Variant},\n}', 'type'),
  snip('trait', 'pub trait ${Name} {\n    fn ${method}(&self);\n}', 'type'),
  snip('for', 'for ${item} in ${iter} {\n    ${}\n}', 'loop'),
  snip('while', 'while ${condition} {\n    ${}\n}', 'loop'),
  snip('if', 'if ${condition} {\n    ${}\n}', 'statement'),
  snip('if let', 'if let ${Some(val)} = ${opt} {\n    ${}\n}', 'statement'),
  snip('vec!', 'vec![${1, 2, 3}]', 'macro'),
  snip('return', 'return ${value};', 'statement'),
  kw('pub'),
  kw('use'),
  kw('mod'),
  kw('crate'),
  kw('self'),
  kw('mut'),
  kw('async'),
  kw('await'),
  kw('Option', 'type'),
  kw('Result', 'type'),
  kw('Some', 'constant'),
  kw('None', 'constant'),
  kw('Ok', 'constant'),
  kw('Err', 'constant'),
  kw('String', 'type')
]

const RUBY_COMPLETIONS = [
  snippetCompletion('def ${name}(${params})\n  ${}\nend', { label: 'def method', type: 'keyword', detail: 'method', boost: 2 }),
  snip('def', 'def ${name}(${params})\n  ${}\nend', 'method'),
  snip('class', 'class ${Name}\n  def initialize(${params})\n    ${}\n  end\nend', 'class'),
  snip('each do', '${items}.each do |${item}|\n  ${puts item}\nend', 'iterator'),
  snip('map do', '${items}.map do |${item}|\n  ${item}\nend', 'iterator'),
  snip('if', 'if ${condition}\n  ${}\nend', 'statement'),
  snip('if/else', 'if ${condition}\n  ${}\nelse\n  ${}\nend', 'statement'),
  snip('case', 'case ${expr}\nwhen ${val}\n  ${}\nelse\n  ${}\nend', 'statement'),
  snip('unless', 'unless ${condition}\n  ${}\nend', 'statement'),
  snip('while', 'while ${condition}\n  ${}\nend', 'loop'),
  snip('begin/rescue', 'begin\n  ${}\nrescue => ${e}\n  puts ${e.message}\nend', 'statement'),
  snip('puts', 'puts ${value}', 'statement'),
  snip('module', 'module ${Name}\n  ${}\nend', 'module'),
  kw('require'),
  kw('require_relative'),
  kw('attr_accessor'),
  kw('attr_reader'),
  kw('elsif'),
  kw('else'),
  kw('return'),
  kw('yield'),
  kw('nil', 'constant'),
  kw('true', 'constant'),
  kw('false', 'constant'),
  kw('self')
]

const PHP_COMPLETIONS = [
  snip('<?php', '<?php\n\n${}\n', 'tag'),
  snip('echo', 'echo ${$value} . "\\n";', 'statement'),
  snip('function', 'function ${name}(${$param}) {\n    ${return $param;}\n}', 'function'),
  snip('foreach', 'foreach (${$items} as ${$item}) {\n    ${}\n}', 'loop'),
  snip('for', 'for (${$i} = 0; ${$i} < ${$n}; ${$i}++) {\n    ${}\n}', 'loop'),
  snip('while', 'while (${$condition}) {\n    ${}\n}', 'loop'),
  snip('class', 'class ${Name} {\n    public function __construct(${$arg}) {\n        ${}\n    }\n}', 'class'),
  snip('if', 'if (${$condition}) {\n    ${}\n}', 'statement'),
  snip('if/else', 'if (${$condition}) {\n    ${}\n} else {\n    ${}\n}', 'statement'),
  snip('switch', 'switch (${$var}) {\n    case ${"a"}:\n        ${}\n        break;\n    default:\n        ${}\n}', 'statement'),
  snip('try/catch', 'try {\n    ${}\n} catch (Exception ${$e}) {\n    echo ${$e}->getMessage();\n}', 'statement'),
  snip('array', '[${"key"} => ${"value"}]', 'array'),
  kw('public'),
  kw('private'),
  kw('protected'),
  kw('static'),
  kw('return'),
  kw('namespace'),
  kw('use'),
  kw('require_once'),
  kw('var_dump', 'function'),
  kw('count', 'function'),
  kw('null', 'constant'),
  kw('true', 'constant'),
  kw('false', 'constant')
]

const JAVA_COMPLETIONS = [
  snip('public static void main', 'public static void main(String[] args) {\n    ${System.out.println("Hello");}\n}', 'entrypoint'),
  snip('System.out.println', 'System.out.println(${value});', 'statement'),
  snip('for', 'for (int ${i} = 0; ${i} < ${n}; ${i}++) {\n    ${}\n}', 'loop'),
  snip('for-each', 'for (${String} ${item} : ${items}) {\n    ${}\n}', 'loop'),
  snip('while', 'while (${condition}) {\n    ${}\n}', 'loop'),
  snip('class', 'public class ${Main} {\n    ${}\n}', 'class'),
  snip('interface', 'public interface ${Name} {\n    ${void method();}\n}', 'interface'),
  snip('if', 'if (${condition}) {\n    ${}\n}', 'statement'),
  snip('if/else', 'if (${condition}) {\n    ${}\n} else {\n    ${}\n}', 'statement'),
  snip('switch', 'switch (${expr}) {\n    case ${1}:\n        ${}\n        break;\n    default:\n        ${}\n}', 'statement'),
  snip('try/catch', 'try {\n    ${}\n} catch (Exception ${e}) {\n    ${e.printStackTrace();}\n}', 'statement'),
  snip('ArrayList', 'List<${String}> ${list} = new ArrayList<>();', 'collection'),
  snip('HashMap', 'Map<${String}, ${Integer}> ${map} = new HashMap<>();', 'collection'),
  snip('return', 'return ${value};', 'statement'),
  kw('public'),
  kw('private'),
  kw('protected'),
  kw('static'),
  kw('final'),
  kw('void', 'type'),
  kw('int', 'type'),
  kw('double', 'type'),
  kw('boolean', 'type'),
  kw('String', 'type'),
  kw('import'),
  kw('new'),
  kw('null', 'constant'),
  kw('true', 'constant'),
  kw('false', 'constant')
]

const C_COMPLETIONS = [
  snip('#include <stdio.h>', '#include <stdio.h>', 'header'),
  snip('#include <stdlib.h>', '#include <stdlib.h>', 'header'),
  snip('#include <string.h>', '#include <string.h>', 'header'),
  snip('int main', 'int main(void) {\n    ${printf("Hello\\n");}\n    return 0;\n}', 'entrypoint'),
  snip('printf', 'printf("${%s\\n}", ${value});', 'statement'),
  snip('scanf', 'scanf("${%d}", &${var});', 'statement'),
  snip('for', 'for (int ${i} = 0; ${i} < ${n}; ${i}++) {\n    ${}\n}', 'loop'),
  snip('while', 'while (${condition}) {\n    ${}\n}', 'loop'),
  snip('if', 'if (${condition}) {\n    ${}\n}', 'statement'),
  snip('if/else', 'if (${condition}) {\n    ${}\n} else {\n    ${}\n}', 'statement'),
  snip('switch', 'switch (${expr}) {\n    case ${1}:\n        ${}\n        break;\n    default:\n        ${}\n}', 'statement'),
  snip('struct', 'typedef struct {\n    ${int x;}\n} ${Name};', 'type'),
  snip('malloc', '(${type} *)malloc(sizeof(${type}) * ${n})', 'memory'),
  snip('return', 'return ${0};', 'statement'),
  kw('int', 'type'),
  kw('char', 'type'),
  kw('float', 'type'),
  kw('double', 'type'),
  kw('void', 'type'),
  kw('size_t', 'type'),
  kw('const'),
  kw('sizeof'),
  kw('NULL', 'constant')
]

const CPP_COMPLETIONS = [
  snip('#include <iostream>', '#include <iostream>', 'header'),
  snip('#include <vector>', '#include <vector>', 'header'),
  snip('#include <string>', '#include <string>', 'header'),
  snip('int main', 'int main() {\n    ${std::cout << "Hello\\n";}\n    return 0;\n}', 'entrypoint'),
  snip('std::cout', 'std::cout << ${value} << "\\n";', 'statement'),
  snip('std::cin', 'std::cin >> ${var};', 'statement'),
  snip('vector', 'std::vector<${int}> ${vec};', 'container'),
  snip('for', 'for (int ${i} = 0; ${i} < ${n}; ${i}++) {\n    ${}\n}', 'loop'),
  snip('for-range', 'for (const auto& ${item} : ${items}) {\n    ${}\n}', 'loop'),
  snip('while', 'while (${condition}) {\n    ${}\n}', 'loop'),
  snip('class', 'class ${Name} {\npublic:\n    ${Name}() {}\n};', 'class'),
  snip('if', 'if (${condition}) {\n    ${}\n}', 'statement'),
  snip('if/else', 'if (${condition}) {\n    ${}\n} else {\n    ${}\n}', 'statement'),
  snip('try/catch', 'try {\n    ${}\n} catch (const std::exception& ${e}) {\n    std::cerr << ${e.what()} << "\\n";\n}', 'statement'),
  snip('struct', 'struct ${Name} {\n    ${int x;}\n};', 'type'),
  snip('return', 'return ${0};', 'statement'),
  kw('using namespace std;'),
  kw('auto'),
  kw('const'),
  kw('constexpr'),
  kw('nullptr', 'constant'),
  kw('std::string', 'type'),
  kw('std::map', 'type'),
  kw('template'),
  kw('typename'),
  kw('public'),
  kw('private')
]

const HTML_COMPLETIONS = [
  snip('html:5', '<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1.0">\n  <title>${Document}</title>\n</head>\n<body>\n  ${}\n</body>\n</html>', 'boilerplate'),
  snip('div', '<div>${}</div>', 'element'),
  snip('span', '<span>${}</span>', 'element'),
  snip('button', '<button type="button">${Click}</button>', 'element'),
  snip('script', '<script>\n  ${}\n</script>', 'element'),
  snip('style', '<style>\n  ${}\n</style>', 'element'),
  snip('script src', '<script src="${script.js}"></script>', 'element'),
  snip('link css', '<link rel="stylesheet" href="${style.css}">', 'element'),
  snip('input', '<input type="${text}" placeholder="${}">', 'element'),
  snip('a', '<a href="${#}">${Link}</a>', 'element'),
  snip('ul', '<ul>\n  <li>${Item}</li>\n</ul>', 'element'),
  snip('p', '<p>${}</p>', 'element'),
  snip('h1', '<h1>${}</h1>', 'element'),
  snip('h2', '<h2>${}</h2>', 'element'),
  snip('section', '<section>\n  ${}\n</section>', 'element'),
  snip('main', '<main>\n  ${}\n</main>', 'element'),
  snip('header', '<header>\n  ${}\n</header>', 'element'),
  snip('footer', '<footer>\n  ${}\n</footer>', 'element'),
  snip('form', '<form>\n  ${}\n</form>', 'element'),
  snip('img', '<img src="${}" alt="${}">', 'element'),
  kw('class=""', 'property'),
  kw('id=""', 'property'),
  kw('style=""', 'property'),
  kw('aria-label=""', 'property')
]

const CSS_COMPLETIONS = [
  snip('flex-center', 'display: flex;\nalign-items: center;\njustify-content: center;', 'layout'),
  snip('grid', 'display: grid;\ngrid-template-columns: repeat(${3}, 1fr);\ngap: ${12px};', 'layout'),
  snip('media', '@media (max-width: ${768px}) {\n  ${}\n}', 'media query'),
  snip('keyframes', '@keyframes ${name} {\n  from { opacity: 0; }\n  to { opacity: 1; }\n}', 'animation'),
  snip('var', 'var(--${token})', 'function'),
  kw('display'),
  kw('flex-direction'),
  kw('align-items'),
  kw('justify-content'),
  kw('gap'),
  kw('padding'),
  kw('margin'),
  kw('background-color'),
  kw('color'),
  kw('border'),
  kw('border-radius'),
  kw('font-size'),
  kw('font-weight'),
  kw('position'),
  kw('width'),
  kw('height'),
  kw('transition')
]

const JSON_COMPLETIONS = [
  snip('object', '{\n  "${key}": "${value}"\n}', 'object'),
  snip('array', '[\n  "${item}"\n]', 'array'),
  snip('pair', '"${key}": "${value}"', 'property'),
  kw('true', 'constant'),
  kw('false', 'constant'),
  kw('null', 'constant')
]

const MD_COMPLETIONS = [
  snip('code block', '```${js}\n${}\n```', 'block'),
  snip('link', '[${text}](${url})', 'link'),
  snip('image', '![${alt}](${url})', 'image'),
  snip('table', '| ${Col 1} | ${Col 2} |\n| --- | --- |\n| ${Val 1} | ${Val 2} |', 'table'),
  snip('task', '- [ ] ${Task}', 'list'),
  snip('heading', '## ${Heading}', 'heading'),
  snip('quote', '> ${Quote}', 'quote'),
  kw('---', 'keyword')
]

const LANGUAGE_COMPLETIONS = {
  py: PYTHON_COMPLETIONS,
  js: JS_COMPLETIONS,
  jsx: JS_COMPLETIONS,
  mjs: JS_COMPLETIONS,
  ts: TS_COMPLETIONS,
  tsx: TS_COMPLETIONS,
  go: GO_COMPLETIONS,
  rs: RUST_COMPLETIONS,
  rb: RUBY_COMPLETIONS,
  php: PHP_COMPLETIONS,
  java: JAVA_COMPLETIONS,
  c: C_COMPLETIONS,
  h: C_COMPLETIONS,
  cpp: CPP_COMPLETIONS,
  hpp: CPP_COMPLETIONS,
  cc: CPP_COMPLETIONS,
  cxx: CPP_COMPLETIONS,
  html: HTML_COMPLETIONS,
  htm: HTML_COMPLETIONS,
  css: CSS_COMPLETIONS,
  json: JSON_COMPLETIONS,
  md: MD_COMPLETIONS,
  markdown: MD_COMPLETIONS
}

const MAX_ROOM_WORDS = 5000

/**
 * Collects unique identifiers from other open room files, bounded to 5,000 words.
 */
export function collectRoomIdentifiers(openFiles, activeFile, getFileText) {
  const words = new Set()
  if (!Array.isArray(openFiles) || typeof getFileText !== 'function') return []

  for (const name of openFiles) {
    if (!name || name === activeFile) continue
    const text = getFileText(name)
    if (!text) continue
    const matches = text.match(/[A-Za-z_$][A-Za-z0-9_$]{1,48}/g)
    if (!matches) continue
    for (const w of matches) {
      words.add(w)
      if (words.size >= MAX_ROOM_WORDS) {
        return Array.from(words, (label) => ({ label, type: 'text', boost: -10 }))
      }
    }
  }
  return Array.from(words, (label) => ({ label, type: 'text', boost: -10 }))
}

/**
 * Creates CodeMirror CompletionSources combining per-language snippets/keywords,
 * current-file words (completeAnyWord), and other open room files' identifiers.
 */
export function createLanguageCompletionSources(ext, getRoomCompletions) {
  const langList = LANGUAGE_COMPLETIONS[ext] || []

  const langSource = (context) => {
    if (langList.length === 0) return null
    const word = context.matchBefore(/[<#]\??[A-Za-z_$][\w$!.:-]*|[A-Za-z_$][\w$!.:-]*/)
    if (!word && !context.explicit) return null

    const from = word ? word.from : context.pos
    const typedText = word ? word.text : ''
    const cleanFrom = typedText.startsWith('<') && !typedText.startsWith('<?') ? from + 1 : from
    if (cleanFrom === context.pos && !context.explicit) return null

    return {
      from: cleanFrom,
      options: langList,
      validFor: /^[#?A-Za-z0-9_$!.:-]*$/
    }
  }

  const roomWordsSource = (context) => {
    if (typeof getRoomCompletions !== 'function') return null
    const word = context.matchBefore(/[A-Za-z_$][A-Za-z0-9_$]*/)
    if (!word && !context.explicit) return null
    const roomOpts = getRoomCompletions()
    if (!Array.isArray(roomOpts) || roomOpts.length === 0) return null
    return {
      from: word ? word.from : context.pos,
      options: roomOpts,
      validFor: /^[A-Za-z0-9_$]*$/
    }
  }

  return [langSource, completeAnyWord, roomWordsSource]
}

/**
 * Predicts obvious sequential/arithmetic patterns in 0ms without hitting an LLM API.
 * Example: a=10 / b=20 / c=30 / d=40 / e=  -> "50"
 *          print(1) / print(2) / [blank] -> "print(3)"
 */
export function predictLocalPattern(beforeText) {
  if (!beforeText || typeof beforeText !== 'string') return ''
  const lines = beforeText.split('\n')
  const curLine = lines[lines.length - 1] || ''
  const prevNonEmpty = []
  for (let i = lines.length - 2; i >= 0 && prevNonEmpty.length < 6; i--) {
    if (lines[i].trim()) prevNonEmpty.unshift(lines[i])
  }
  if (prevNonEmpty.length < 2) return ''

  // Case 1: Assignment with numeric progression where user typed LHS + '=' (e.g., e=)
  const curAssignMatch = curLine.match(/^(\s*)((?:const|let|var|mut)?\s*[A-Za-z_$][\w$]*\s*=\s*)$/)
  if (curAssignMatch) {
    const parsedNums = prevNonEmpty
      .slice(-4)
      .map((l) => l.match(/^\s*(?:const|let|var|mut)?\s*[A-Za-z_$][\w$]*\s*=\s*(-?\d+(?:\.\d+)?)\s*(;?)\s*$/))
    if (parsedNums.length >= 2 && parsedNums.every(Boolean)) {
      const n1 = Number(parsedNums[parsedNums.length - 2][1])
      const n2 = Number(parsedNums[parsedNums.length - 1][1])
      const semi = parsedNums[parsedNums.length - 1][2] || ''
      if (Number.isFinite(n1) && Number.isFinite(n2)) {
        const nextVal = n2 + (n2 - n1)
        const formatted = Number.isInteger(n1) && Number.isInteger(n2) ? String(Math.round(nextVal)) : String(nextVal)
        return formatted + semi
      }
    }
  }

  // Case 2: Blank/indented new line after sequential assignments (a=10, b=20 -> c=30; x1=1, x2=2 -> x3=3)
  if (curLine.trim() === '') {
    const indent = curLine
    const p1 = prevNonEmpty[prevNonEmpty.length - 2].match(/^(\s*)((?:const|let|var)?\s*)([A-Za-z_$][\w$]*)(\s*=\s*)(-?\d+)\s*(;?)\s*$/)
    const p2 = prevNonEmpty[prevNonEmpty.length - 1].match(/^(\s*)((?:const|let|var)?\s*)([A-Za-z_$][\w$]*)(\s*=\s*)(-?\d+)\s*(;?)\s*$/)
    if (p1 && p2 && p1[2] === p2[2]) {
      const name1 = p1[3]
      const name2 = p2[3]
      const v1 = parseInt(p1[5], 10)
      const v2 = parseInt(p2[5], 10)
      const nextVal = v2 + (v2 - v1)
      let nextName = null
      if (name1.length === 1 && name2.length === 1 && name2.charCodeAt(0) === name1.charCodeAt(0) + 1 && /[a-yA-Y]/.test(name2)) {
        nextName = String.fromCharCode(name2.charCodeAt(0) + 1)
      } else {
        const m1 = name1.match(/^(.*?)(\d+)$/)
        const m2 = name2.match(/^(.*?)(\d+)$/)
        if (m1 && m2 && m1[1] === m2[1] && parseInt(m2[2], 10) === parseInt(m1[2], 10) + 1) {
          nextName = m2[1] + String(parseInt(m2[2], 10) + 1)
        }
      }
      if (nextName) {
        const linePrefix = indent ? '' : p2[1]
        return `${linePrefix}${p2[2]}${nextName}${p2[4]}${nextVal}${p2[6] || ''}`
      }
    }

    // Case 3: Repeated call/statement with single incrementing integer (print(1), print(2) -> print(3))
    const l1 = prevNonEmpty[prevNonEmpty.length - 2]
    const l2 = prevNonEmpty[prevNonEmpty.length - 1]
    const d1 = l1.match(/^(.*?)(-?\d+)(\D*)$/)
    const d2 = l2.match(/^(.*?)(-?\d+)(\D*)$/)
    if (d1 && d2 && d1[1] === d2[1] && d1[3] === d2[3]) {
      const step = parseInt(d2[2], 10) - parseInt(d1[2], 10)
      if (step !== 0 && Math.abs(step) <= 100) {
        const prefix = curLine ? d2[1].trimStart() : d2[1]
        return `${prefix}${parseInt(d2[2], 10) + step}${d2[3]}`
      }
    }
  }

  return ''
}
