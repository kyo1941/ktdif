import assert from 'node:assert/strict';
import test from 'node:test';
import {
  findMentions,
  functionBodyStart,
  KotlinSource,
  outlineSymbols,
  propertyBodyStart,
  readTypeHeader,
  splitTopLevel,
  supertypeNameSpans,
} from '../src/application/kotlin-structure.ts';

const names = (text: string, lowerCase: string[] = []) => {
  const { code } = new KotlinSource(text);
  return findMentions(code, { start: 0, end: code.length }, new Set(lowerCase))
    .map(mention => mention.chain.map(part => part.name).join('.'));
};

test('Kotlin source reading ignores comments and literals but keeps string template code', () => {
  assert.deepEqual(names([
    '// Commented',
    '/* Outer /* Nested */ StillComment */',
    'val a = "Literal ${Formatter.of("Inner")} Tail"',
    'val b = """Raw "Quoted" ${Raw.of()}"""',
    "val c = 'C'",
    'val d: After',
  ].join('\n')), ['Formatter', 'Raw', 'After']);

  const source = new KotlinSource('a\r\n  "x" Bar');
  assert.equal(source.code.length, source.text.length);
  assert.deepEqual(source.positionAt(source.code.indexOf('Bar')), { line: 1, character: 6 });
  assert.equal(source.offsetAt({ line: 1, character: 6 }), source.code.indexOf('Bar'));
});

test('mentions keep qualified chains, skip annotations, and include requested lower-case functions', () => {
  assert.deepEqual(
    names('@Inject @field:Named fun load(m: Map<Key, Item>, f: (Item) -> UiState.Shown) = other.toUi()', ['toUi']),
    ['Map', 'Key', 'Item', 'Item', 'UiState.Shown', 'toUi'],
  );
  assert.deepEqual(names('val x = state.Loading\nFoo()\nBar()'), ['Loading', 'Foo', 'Bar']);
});

test('package and imports are read with aliases', () => {
  const source = new KotlinSource('package demo.ui\n\nimport demo.Item\nimport demo.data.Item as ItemRow\nimport demo.all.*\n');
  assert.equal(source.packageName, 'demo.ui');
  assert.deepEqual([...source.imports], [['Item', 'demo.Item'], ['ItemRow', 'demo.data.Item']]);
});

test('type headers separate constructor parameters, supertypes, and body', () => {
  const code = 'class Store<T : Any> @Inject constructor(private val dao: Dao, clock: Clock = Clock()) : Base<T>(dao), Repo by dao, Map<A, B> where T : Named, T : Other { val x = 1 }';
  const header = readTypeHeader(code, code.indexOf('Store') + 5, code.length);
  const parameters = code.slice(header.constructorParameters!.start, header.constructorParameters!.end);
  assert.equal(parameters, 'private val dao: Dao, clock: Clock = Clock()');
  assert.equal(splitTopLevel(code, header.constructorParameters!).length, 2);
  assert.deepEqual(
    supertypeNameSpans(code, header.supertypes!).map(span => code.slice(span.start, span.end).trim()),
    ['Base', 'Repo', 'Map'],
  );
  assert.equal(code[header.bodyStart], '{');
});

test('member declarations end where their body starts', () => {
  const fn = 'fun load(id: Id = Id()): Item = dao.load(id)';
  assert.equal(fn.slice(0, functionBodyStart(fn, 8, fn.length)).trim(), 'fun load(id: Id = Id()): Item');
  const property = 'val isOpen: Boolean get() = page is Page.Open';
  assert.equal(property.slice(0, propertyBodyStart(property, 10, property.length)).trim(), 'val isOpen: Boolean');
});

test('the source outline covers nested types, multi-line members, enum entries, and companions', () => {
  const source = new KotlinSource([
    'package demo',
    '',
    'sealed interface State {',
    '  data object Loading : State',
    '  data class Shown(val item: Item) : State',
    '}',
    'enum class Mode(val id: Int) { ON(1), OFF(2); fun next() = ON }',
    'class Store(',
    '  private val dao: Dao,',
    ') : Base() {',
    '  val ready: Boolean',
    '    get() = true',
    '  fun load(',
    '    id: Id,',
    '  ): Item {',
    '    val local = 1',
    '    return dao.get(id)',
    '  }',
    '  companion object { const val MAX = 1 }',
    '}',
    'fun Item.toRow() = Row(',
    '  name,',
    ')',
  ].join('\n'));
  const print = (symbols: ReturnType<typeof outlineSymbols>): string[] =>
    symbols.flatMap(s => [`${s.name}:${s.range.start.line}-${s.range.end.line}`, ...print(s.children).map(c => `${s.name}/${c}`)]);
  assert.deepEqual(print(outlineSymbols(source)), [
    'State:2-5', 'State/Loading:3-3', 'State/Shown:4-4', 'State/Shown/item:4-4',
    'Mode:6-6', 'Mode/id:6-6', 'Mode/ON:6-6', 'Mode/OFF:6-6', 'Mode/next:6-6',
    'Store:7-19', 'Store/dao:7-8', 'Store/ready:10-11', 'Store/load:12-17', 'Store/Companion:18-18', 'Store/Companion/MAX:18-18',
    'toRow:20-22',
  ]);
});

test('an outlined declaration starts at its own annotations', () => {
  const source = new KotlinSource([
    '@file:Suppress("X")',
    'package demo',
    'import a.B',
    '@Entity(',
    '  keys = [Key(entity = Session::class)],',
    ')',
    '@Serializable',
    'internal data class Record(val id: String) {',
    '  init { call(@Inline { 1 }) }',
    '  @Provides',
    '  fun load() {}',
    '  fun plain() {}',
    '}',
    'class Next',
  ].join('\n'));
  const [record, next] = outlineSymbols(source);
  assert.deepEqual([record.range.start, next.range.start.line], [{ line: 3, character: 0 }, 13]);
  assert.deepEqual(record.children.slice(1).map(child => child.range.start.line), [9, 11]);
});
