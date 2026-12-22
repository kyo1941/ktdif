import assert from 'node:assert/strict';
import test from 'node:test';
import {
  findMentions,
  functionBodyStart,
  KotlinSource,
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
