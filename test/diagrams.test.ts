import assert from 'node:assert/strict';
import test from 'node:test';
import { detectStereotype, isKotlinTestPath, validateDiagramFiles } from '../src/application/diagrams.ts';
import type { ClassDiagram, DiagramFileInput } from '../src/application/diagrams.ts';
import { review } from '../src/application/service.ts';
import type { DefinitionPort } from '../src/application/service.ts';
import { repository } from '../src/infrastructure/repository.ts';

const revision = '4'.repeat(40);
const otherRevision = '5'.repeat(40);

function reviewSources(
  sources: Record<string, string>,
  options: { patches?: Record<string, string>; definitions?: Partial<DefinitionPort> } = {},
) {
  const targetsOf = (name: string) => Object.entries(sources).flatMap(([path, source]) => {
    const declaration = new RegExp(`\\b(?:class|interface|object|fun)\\s+(${name})\\b`).exec(source);
    if (!declaration) return [];
    const before = source.slice(0, declaration.index + declaration[0].length - name.length).split('\n');
    return [{ revision, path, line: before.length - 1, character: before.at(-1)!.length }];
  });
  const nameAt = (source: string, line: number, character: number) =>
    /^\w+/.exec(source.split('\n')[line].slice(character))?.[0] ?? '';
  return review({
    ...repository,
    async blob(_root, _revision, path) {
      return Buffer.from(sources[path]);
    },
    async diff(_root, _parent, _before, _commit, after) {
      return options.patches?.[after] ?? '';
    },
  }, {
    async find(_root, source, position, text) {
      return targetsOf(nameAt(text, position.line, position.character));
    },
    ...options.definitions,
  });
}

async function diagramOf(
  sources: Record<string, string>,
  files: DiagramFileInput[],
  options: Parameters<typeof reviewSources>[1] = {},
): Promise<ClassDiagram> {
  return reviewSources(sources, options).diagram('/repo', { kind: 'class', side: 'after', revision, otherRevision, files });
}

const added = (...paths: string[]) => paths.map(path => ({ before: null, after: path }));
const modified = (...paths: string[]) => paths.map(path => ({ before: path, after: path }));

function relations(diagram: ClassDiagram): string[] {
  const nameById = new Map(diagram.nodes.map(node => [node.id, node.name]));
  return diagram.edges
    .map(edge => `${nameById.get(edge.from)} ${edge.kind} ${nameById.get(edge.to)}${edge.via.length ? ` via ${edge.via.join(',')}` : ''}`)
    .sort();
}

test('Kotlin declarations are recognised by stereotype and test path', () => {
  assert.equal(detectStereotype('sealed interface UiState', 11), 'sealed interface');
  assert.equal(detectStereotype('fun interface Factory {', 11), 'fun interface');
  assert.equal(detectStereotype('data class ShoppingItem(val id: String)', 5), 'data class');
  assert.equal(detectStereotype('enum class UnitKind', 5), 'enum');
  assert.equal(detectStereotype('object EmptyRepo', 5), 'object');
  assert.equal(isKotlinTestPath('shared/src/commonTest/kotlin/ShoppingListViewModelTest.kt'), true);
  assert.equal(isKotlinTestPath('app/src/androidTest/kotlin/MainActivityUi.kt'), true);
  assert.equal(isKotlinTestPath('src/main/kotlin/LatestItems.kt'), false);
  assert.equal(isKotlinTestPath('src/main/kotlin/ContestRepo.kt'), false);
});

test('relationships are read from the whole declaration and named by their strongest role', async () => {
  const diagram = await diagramOf({
    'Graph.kt': 'interface Graph {\n  fun screen(): Screen\n}',
    'Screen.kt': [
      'class Screen(private val repo: Repo, clock: Clock) : Base(), Closeable {',
      '  fun first() {}',
      '  val lookup: Map<Key, Item>? = null',
      '  fun render(onEvent: (Item) -> Event) { Logger.log("Ignored") }',
      '}',
    ].join('\n'),
    'Types.kt': [
      'interface Repo', 'class Clock', 'open class Base', 'interface Closeable', 'class Key', 'class Item',
      'class Event', 'object Logger', 'class Ignored',
    ].join('\n'),
  }, added('Graph.kt', 'Screen.kt', 'Types.kt'));

  assert.deepEqual(relations(diagram), [
    'Graph signature Screen via screen',
    'Screen extends Base',
    'Screen holds Item via lookup',
    'Screen holds Key via lookup',
    'Screen holds Repo via repo',
    'Screen implements Closeable',
    'Screen signature Clock via clock',
    'Screen signature Event via render',
    'Screen uses Logger via render',
  ]);
});

test('top-level functions become a file card and connect to what they call', async () => {
  const diagram = await diagramOf({
    'ui/ItemScreen.kt': 'package ui\nimport model.toRow\n@Composable\nfun ItemScreen(vm: ItemViewModel) {\n  Header()\n  vm.item.toRow()\n}',
    'ui/Header.kt': 'package ui\n@Composable\nfun Header() {}',
    'ui/ItemViewModel.kt': 'package ui\nclass ItemViewModel { fun toRow() {} }',
    'model/Rows.kt': 'package model\nfun Item.toRow() = 1',
  }, added('ui/ItemScreen.kt', 'ui/Header.kt', 'ui/ItemViewModel.kt', 'model/Rows.kt'), {
    definitions: {
      async find(_root, _source, position, text) {
        const at = text.split('\n')[position.line].slice(position.character);
        if (at.startsWith('toRow')) return [{ revision, path: 'model/Rows.kt', line: 1, character: 9 }];
        if (at.startsWith('Header')) return [{ revision, path: 'ui/Header.kt', line: 2, character: 4 }];
        return [];
      },
    },
  });
  assert.equal(diagram.nodes.find(node => node.name === 'ItemScreen.kt')?.stereotype, 'file');
  assert.deepEqual(relations(diagram), [
    'ItemScreen.kt signature ItemViewModel via ItemScreen',
    'ItemScreen.kt uses Header.kt via ItemScreen',
    'ItemScreen.kt uses Rows.kt via ItemScreen',
  ]);
});

test('nested values are listed in their enclosing card while nested behavior gets its own card', async () => {
  const diagram = await diagramOf({
    'State.kt': [
      'sealed interface State {',
      '  data object Loading : State',
      '  data class Shown(val item: Item) : State',
      '  class Editing : State { fun save() {} }',
      '  companion object { fun initial(): State = Loading }',
      '}',
    ].join('\n'),
    'Item.kt': 'class Item',
    'Mode.kt': 'enum class Mode { ON, OFF }',
  }, added('State.kt', 'Item.kt', 'Mode.kt'));
  assert.deepEqual(diagram.nodes.map(node => node.name).sort(), ['Item', 'Mode', 'State', 'State.Editing']);
  assert.deepEqual(
    diagram.nodes.find(node => node.name === 'State')!.members.map(member => `${member.kind} ${member.signature}`),
    ['entry Loading', 'entry Shown(item)', 'method initial(): State'],
  );
  assert.deepEqual(diagram.nodes.find(node => node.name === 'Mode')!.members.map(member => member.name), ['ON', 'OFF']);
  assert.deepEqual(relations(diagram), ['State holds Item via Shown.item', 'State.Editing implements State']);
});

test('changed islands are joined by the unchanged type that uses both, found in either direction', async () => {
  const sources = {
    'A.kt': 'class A { fun run() {} }',
    'B.kt': 'class B { fun run() {} }',
    'Wiring.kt': 'class Wiring(private val a: A, private val b: B) { fun start() {} }',
    'Lonely.kt': 'class Lonely(private val a: A)',
  };
  const withoutSearch = await diagramOf(sources, added('A.kt', 'B.kt'));
  assert.deepEqual(relations(withoutSearch), []);

  const diagram = await diagramOf(sources, added('A.kt', 'B.kt'), {
    definitions: {
      async references(_root, source) {
        return source.path === 'A.kt'
          ? [{ revision, path: 'Wiring.kt', line: 0, character: 31 }, { revision, path: 'Lonely.kt', line: 0, character: 31 }]
          : [];
      },
    },
  });
  assert.deepEqual(relations(diagram).slice(0, 3), ['Lonely holds A via a', 'Wiring holds A via a', 'Wiring holds B via b']);
  assert.equal(diagram.nodes.find(node => node.name === 'Wiring')!.status, 'context');
});

test('shared value types are not drawn as if they connected the change', async () => {
  const diagram = await diagramOf({
    'A.kt': 'class A(val id: ItemId) { fun run() {} }',
    'B.kt': 'class B(val id: ItemId) { fun run() {} }',
    'ItemId.kt': '@JvmInline\nvalue class ItemId(val raw: String) { fun short() = raw }',
  }, added('A.kt', 'B.kt'));
  assert.deepEqual(diagram.nodes.map(node => node.name), ['A', 'B']);
});

test('changes, including pure deletions, mark only the touched types, members, and relationships', async () => {
  const diagram = await diagramOf({
    'Store.kt': [
      'class Store(private val dao: Dao) {',
      '  fun load(): Item = dao.get()',
      '  fun clear() {}',
      '}',
      'class Untouched',
      'class Trimmed {',
      '  fun kept() {}',
      '}',
    ].join('\n'),
    'Dao.kt': 'class Dao { fun get() {} }',
    'Item.kt': 'class Item',
  }, [...modified('Store.kt'), ...added('Item.kt')], {
    patches: {
      'Store.kt': '@@ -2,1 +2,1 @@\n-  fun load(): Any = dao.get()\n+  fun load(): Item = dao.get()\n@@ -8,1 +7,0 @@\n-  fun removed() {}\n',
    },
  });
  assert.deepEqual(
    diagram.nodes.map(node => `${node.name}:${node.status}`).sort(),
    ['Dao:context', 'Item:added', 'Store:modified', 'Trimmed:modified'],
  );
  const store = diagram.nodes.find(node => node.name === 'Store')!;
  assert.deepEqual(store.members.filter(member => member.changed).map(member => member.name), ['load']);
  assert.deepEqual(diagram.edges.map(edge => `${edge.kind}:${edge.changed}`).sort(), ['holds:false', 'signature:true']);
});

test('inferred property types and unchanged implementations of a changed contract are connected', async () => {
  const diagram = await diagramOf({
    'Repo.kt': 'interface Repo { fun load() }',
    'RoomRepo.kt': 'class RoomRepo : Repo { override fun load() {} }',
    'Owner.kt': 'class Owner(db: Db) {\n  private val dao = db.dao()\n}',
    'Dao.kt': 'interface Dao { fun get() }',
  }, added('Repo.kt', 'Owner.kt', 'Dao.kt'), {
    definitions: {
      async typeDefinition(_root, _source, position) {
        return position.line === 1 ? [{ revision, path: 'Dao.kt', line: 0, character: 10 }] : [];
      },
      async typeHierarchyGraph(_root, source) {
        return {
          item: null,
          supertypes: [],
          subtypes: source.path === 'Repo.kt'
            ? [{ name: 'RoomRepo', kind: 5, revision, path: 'RoomRepo.kt', line: 0, character: 6 }]
            : [],
        };
      },
    },
  });
  assert.deepEqual(relations(diagram), ['Owner holds Dao via dao', 'RoomRepo implements Repo']);
});

test('large and partly unanswered changes say what is missing instead of hiding it', async () => {
  const sources = Object.fromEntries(Array.from({ length: 90 }, (_, i) => [`T${i}.kt`, `class T${i}`]));
  const large = await diagramOf(sources, added(...Object.keys(sources)));
  assert.equal(large.nodes.length + large.omittedTypes.length, 90);
  assert.ok(large.omittedTypes.length > 0);

  let failing = true;
  let lookups = 0;
  const app = reviewSources({ 'A.kt': 'class A(val b: Unknown)' }, {
    definitions: {
      async find() {
        lookups++;
        if (failing) throw new Error('LSP is unavailable');
        return [];
      },
    },
  });
  const request = { kind: 'class' as const, side: 'after' as const, revision, files: added('A.kt') };
  assert.equal((await app.diagram('/repo', request)).unansweredLookups, 1);
  failing = false;
  const answered = await app.diagram('/repo', request);
  assert.equal(answered.unansweredLookups, 0);
  assert.equal(await app.diagram('/repo', request), answered);
  assert.equal(lookups, 2);
});

test('a definition jump goes ahead of the lookups a diagram has not sent yet', async () => {
  const jump = Promise.withResolvers<void>();
  const jumping = Promise.withResolvers<void>();
  let diagramLookups = 0;
  const app = reviewSources({ 'A.kt': 'class A(val b: Unknown)', 'Jump.kt': 'class Jump(val c: Other)' }, {
    definitions: {
      async find(_root, source) {
        if (source.path === 'A.kt') {
          diagramLookups++;
          return [];
        }
        jumping.resolve();
        await jump.promise;
        return [];
      },
    },
  });

  const definition = app.definition('/repo', { revision, path: 'Jump.kt' }, { line: 0, character: 18 });
  await jumping.promise;
  const diagram = app.diagram('/repo', { kind: 'class', side: 'after', revision, files: added('A.kt') });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(diagramLookups, 0);

  jump.resolve();
  await definition;
  await diagram;
  assert.equal(diagramLookups, 1);
});

test('a large diagram keeps the number of simultaneous lookups small', async () => {
  const sources = Object.fromEntries(Array.from({ length: 20 }, (_, file) => [
    `F${file}.kt`,
    `class F${file}(${Array.from({ length: 20 }, (_, index) => `val p${index}: Unknown${file}x${index}`).join(', ')})`,
  ]));
  let active = 0;
  let most = 0;
  let total = 0;
  await diagramOf(sources, added(...Object.keys(sources)), {
    definitions: {
      async find() {
        total++;
        most = Math.max(most, ++active);
        await new Promise(resolve => setImmediate(resolve));
        active--;
        return [];
      },
    },
  });
  assert.equal(total, 400);
  assert.equal(most, 8);
});

test('diagram requests accept many files and reject unusable paths', () => {
  const files = Array.from({ length: 120 }, (_, i) => ({ before: null, after: `F${i}.kt` }));
  assert.equal(validateDiagramFiles(files).length, 120);
  assert.deepEqual(validateDiagramFiles([{ before: '', after: 'a\0b' }, null]), []);
});

test('extension members keep their receiver readable from language server details', async () => {
  const range = (line: number) => ({ start: { line, character: 0 }, end: { line, character: 30 } });
  const symbol = (name: string, kind: number, line: number, character: number, detail: string) => ({
    name, kind, detail, range: range(line), selectionRange: { start: { line, character }, end: { line, character: character + name.length } }, children: [],
  });
  const diagram = await diagramOf({ 'Rows.kt': 'fun Item.toRow(n: Int) = Row(n)\nval Item.label: String get() = ""' }, added('Rows.kt'), {
    definitions: {
      async documentSymbols() {
        return [symbol('toRow', 12, 0, 9, 'Item.(Int): Row'), symbol('label', 7, 1, 9, 'Item.: String')];
      },
    },
  });
  assert.deepEqual(diagram.nodes[0].members.map(member => member.signature), ['Item.toRow(Int): Row', 'Item.label: String']);
});

test('generated sources are neither read nor drawn', async () => {
  const diagram = await diagramOf({ 'A.kt': 'class A(private val res: Res)' }, added('A.kt'), {
    definitions: {
      async find() {
        return [{ revision, path: 'app/build/generated/kotlin/Res.kt', line: 0, character: 7 }];
      },
    },
  });
  assert.deepEqual(diagram.nodes.map(node => node.name), ['A']);
  assert.equal(diagram.unansweredLookups, 0);
});

test('a factory function sharing its type name is told apart from the type', async () => {
  const sources = {
    'usecase/Finish.kt': 'package usecase\nfun interface Finish { fun invoke() }\nfun Finish(repo: Repo): Finish = object : Finish {\n}',
    'usecase/Repo.kt': 'package usecase\ninterface Repo',
    'app/Graph.kt': 'package app\nimport usecase.Finish\nimport usecase.Repo\ninterface Graph {\n  fun finish(repo: Repo): Finish = Finish(repo)\n}',
  };
  const diagram = await diagramOf(sources, added(...Object.keys(sources)), {
    definitions: {
      async find(_root, _source, position, text) {
        const at = text.split('\n')[position.line].slice(position.character);
        if (/^Finish\(/.test(at)) return [{ revision, path: 'usecase/Finish.kt', line: 2, character: 4 }];
        if (/^Finish\b/.test(at)) return [{ revision, path: 'usecase/Finish.kt', line: 1, character: 14 }];
        return [];
      },
    },
  });
  assert.deepEqual(relations(diagram), [
    'Finish.kt signature Finish via Finish',
    'Finish.kt signature Repo via Finish',
    'Graph signature Finish via finish',
    'Graph signature Repo via finish',
    'Graph uses Finish.kt via finish',
  ]);
});

test('annotations on a type and receivers of extension properties are read with their own role', async () => {
  const sources = {
    'Record.kt': '@Entity(foreignKeys = [ForeignKey(entity = Session::class)])\ndata class Record(val id: String)',
    'Session.kt': 'data class Session(val key: String)',
    'Labels.kt': 'val Session.label: String get() = key',
  };
  assert.deepEqual(relations(await diagramOf(sources, added(...Object.keys(sources)))), [
    'Labels.kt signature Session via label',
    'Record uses Session',
  ]);
});

test('members used through values whose type is never written connect to the owning type', async () => {
  const sources = {
    'Finish.kt': 'class Finish(private val repo: Repo) {\n  fun run() {\n    val session = repo.find()\n    repo.delete(session.key)\n    other.key\n  }\n}',
    'Repo.kt': 'interface Repo {\n  fun find()\n  fun delete()\n}',
    'Session.kt': 'data class Session(val key: String)',
  };
  const asked: string[] = [];
  const diagram = await diagramOf(sources, added(...Object.keys(sources)), {
    definitions: {
      async find(_root, _source, position, text) {
        const line = text.split('\n')[position.line];
        asked.push(line.slice(Math.max(0, position.character - 8)));
        if (line.slice(0, position.character).endsWith('session.')) return [{ revision, path: 'Session.kt', line: 0, character: 23 }];
        if (line.slice(position.character).startsWith('Repo')) return [{ revision, path: 'Repo.kt', line: 0, character: 10 }];
        return [];
      },
    },
  });
  assert.deepEqual(relations(diagram), ['Finish holds Repo via repo', 'Finish uses Session via run']);
  assert.equal(asked.some(text => text.includes('delete(')), false);
});

test('unchanged cards shown together are connected to each other', async () => {
  const sources = {
    'Dao.kt': 'interface Dao {\n  fun get()\n}',
    'Database.kt': 'abstract class Database {\n  abstract fun dao(): Dao\n}',
    'Store.kt': 'class Store(private val database: Database, private val dao: Dao) {\n  fun load() {}\n}',
    'Screen.kt': 'class Screen(private val store: Store, private val database: Database)',
  };
  const diagram = await diagramOf(sources, added('Dao.kt', 'Screen.kt'));
  assert.ok(relations(diagram).includes('Store holds Database via database'), relations(diagram).join('\n'));
});
