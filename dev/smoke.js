/*
 * Drives the real built bundle outside a browser.
 *
 *     npm run build && npm run smoke
 *
 * A **virtual dataset** control that *writes*. `updateView` returns the element
 * it wants rendered, so these assertions read the props it handed down and the
 * calls it made — and here the calls are the more interesting half, because
 * moving a card is an optimistic update that has to move back when the server
 * refuses.
 *
 * Why it exists alongside `npm start`: that harness reports no second page and
 * has no Web API, so it can reach neither the paging code nor the write. And
 * the write's failure path is the one that matters most: it is where a card
 * that has visibly moved either returns to where the record actually is, or
 * sits somewhere it never went.
 *
 * **What passing here does NOT mean.** Every value is supplied by this file. It
 * cannot tell you that a real `updateRecord` accepts this payload, that a
 * choice column takes the lane value, or that drag and drop works — the
 * assertions drive the callbacks the component would call, not a pointer.
 */

const fs = require('fs');
const vm = require('vm');
const path = require('path');

const root = path.join(__dirname, '..');
const dom = require('./dom.js');
const host = require('./host.js');
const fixture = require('./fixture.js');
const clock = require('./clock.js');

const BUNDLE = path.join(root, 'out', 'controls', 'KanbanBoard', 'bundle.js');

if (!fs.existsSync(BUNDLE)) {
    console.error('\n  No bundle at out/controls/KanbanBoard. Run npm run build first.\n');
    process.exit(1);
}

/* ----------------------------------------------------------- the platform */

dom.install(global);

const time = clock.install(Date.UTC(2026, 0, 1, 12, 0, 0), global);

const registration = host.captureRegistration(global);

const source = fs.readFileSync(BUNDLE, 'utf8');

const reactGlobals = [...new Set(source.match(/\bReactv[\w]*\b/g) || [])];
const fluentGlobals = [...new Set(source.match(/\bFluentUIReact[\w]*\b/g) || [])];

if (reactGlobals.length > 0) {
    const React = require(path.join(root, 'node_modules', 'react'));

    reactGlobals.forEach((name) => {
        global[name] = React;
    });
}

const fluent = new Proxy({}, { get: (_t, name) => (typeof name === 'string' ? name : undefined) });

fluentGlobals.forEach((name) => {
    global[name] = fluent;
});

vm.runInThisContext(source, { filename: 'bundle.js' });

/* ---------------------------------------------------------------- harness */

const results = [];

function check(label, ok, detail) {
    results.push({ ok, label, detail });
}

/*
 * `getString` answers with a marked key rather than a real string, so an
 * assertion can tell "read from the .resx" apart from "hardcoded in the
 * source" — which would otherwise look identical in the output.
 *
 * `KanbanBoard_MoveFailed` keeps its `{0}`, because the control substitutes the
 * card's title into it. A marker with the placeholder stripped out turns that
 * substitution into a silent no-op — which would pass an assertion about the
 * message existing while proving the opposite of the one that matters: that a
 * failure names the card it was.
 */
const marked = (key) => (key === 'KanbanBoard_MoveFailed' ? 'resx:KanbanBoard_MoveFailed {0}' : `resx:${key}`);

/** The GUID `openForm` resolves for a saved row: braced and upper-case, as measured. */
const SAVED = { savedEntityReference: [{ id: '{436E09A8-1F2B-4C3D-8E9F-0A1B2C3D4E5F}', entityType: 'new_workitem', name: 'New' }] };

/**
 * Every input the manifest declares, with its defaults.
 *
 * Stated in full rather than left to fall through as `undefined`: the platform
 * hands down `{ raw: … }` for every property in the manifest, defaulted if the
 * maker set nothing, so a fixture omitting one tests a host that does not
 * exist.
 */
const INPUTS = {
    // No `pageSize`, and that is the manifest's own state rather than an
    // omission: the property carries no `default-value`, so a maker who never
    // touched it hands the control nothing. Seeding it here would make the
    // adopt-the-host path unreachable from every bind in this file.
    lanes: '',
    laneWidth: 280,
    laneColors: true,
    openOnCardClick: true,
    showSearch: true,
    allowCreate: true,
    // 0.4.0, both empty — no limits, and the parent lookup found, not named.
    laneLimits: '',
    parentLookup: '',
    // 0.5.0, the manifest's own defaults: no maker sort, and the menu off.
    sortBy: '',
    showSort: false,
    // 0.6.0, the manifest's own default: selection off.
    selectCards: false,
};

const live = [];

function disposeAll() {
    while (live.length > 0) {
        live.pop().destroy();
    }
}

function bind(options) {
    // `pageSize` here is the **host's** — what `paging.pageSize` reports and
    // what the board therefore adopts when the maker set nothing. It is not the
    // control's input; that lives in `inputs` and is deliberately unset.
    const settings = { pageSize: 50, ...options, inputs: { ...INPUTS, ...((options || {}).inputs || {}) } };
    const handle = host.createHost(fixture, { getString: marked, ...settings });
    const container = dom.createElement('div');
    const instance = new registration.ctor();

    let notifications = 0;

    instance.init(
        handle.context,
        () => {
            notifications += 1;
        },
        {},
        container,
    );

    let driven = host.drive(instance, handle, 10);

    const view = {
        instance,
        handle,
        get driven() {
            return driven;
        },
        props: () => (driven.element && driven.element.props) || {},
        calls: () => handle.state.calls,
        notifications: () => notifications,
        settle: () => {
            driven = host.drive(instance, handle, 10);

            return driven;
        },
        destroy: () => {
            instance.destroy();

            const at = live.indexOf(view);

            if (at !== -1) {
                live.splice(at, 1);
            }
        },
    };

    live.push(view);

    return view;
}

/** Let the promise chain behind a move settle before reading the result. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

check('bundle registered a control', typeof registration.ctor === 'function');

if (typeof registration.ctor !== 'function') {
    report();
}

/* ------------------------------------------------------- what it hands down */

const plain = bind({});

check('settles instead of refreshing forever', plain.driven.looping === false, `${plain.driven.passes} passes`);

/*
 * The assertion about a call that must **not** happen.
 *
 * `pageSize` carried `default-value="50"`, so a maker who never touched the
 * property still produced a control that told the host how many rows to fetch —
 * replacing the *Rows per page* the user had set on a main grid and the row
 * count the maker set on a subgrid. `pcf-row-commands` shipped that and had to
 * be released twice to take it back out. The property has no default now:
 * unset, the board takes whatever the host is already fetching.
 */
check(
    'an unset page size overrides nothing — the host is already paging',
    plain.calls().filter((call) => call.startsWith('setPageSize')).length === 0,
    plain.calls().join(' '),
);

/*
 * **A canvas app hands an unset whole number over as `0`, never `null`** — the
 * formula Studio writes for it, and `Blank()` arrives the same way. The clamp
 * to one row then fetched a card at a time: the 0.4.8 probe in the published
 * test app read `pageSize: 1`, one card loaded of 23.
 */
for (const unset of [0, -1]) {
    const zeroPage = bind({ host: 'canvas', inputs: { pageSize: unset } });

    check(
        `a page size of ${unset} is unset, as a canvas app hands it over: nothing asked for, the host's page of cards`,
        zeroPage.calls().filter((call) => call.startsWith('setPageSize')).length === 0
            && zeroPage.props().cards.length === plain.props().cards.length && plain.props().cards.length > 1,
        `${zeroPage.props().cards.length} cards against ${plain.props().cards.length}, calls: ${zeroPage.calls().join(' ')}`,
    );
}

const overriding = bind({ inputs: { pageSize: 3 } });

check(
    'a page size the maker did set is asked for once and then left alone',
    overriding.calls().filter((call) => call.startsWith('setPageSize')).length === 1,
    overriding.calls().join(' '),
);

/*
 * A main grid answers the width and never the height — `-1` for the life of the
 * control, however politely it asks. A control that waits for a positive number
 * waits forever, which is how `pcf-row-commands` ran its rows off the bottom of
 * a page and took the pager with them.
 */
const unmeasured = bind({ width: 900, quirks: { heightUnmeasured: true } });

check(
    'renders on a host that measures a width and never a height',
    unmeasured.handle.context.mode.allocatedHeight === -1 && !unmeasured.driven.looping,
    `allocatedHeight ${unmeasured.handle.context.mode.allocatedHeight}`,
);

check('returns an element rather than writing into a container', plain.driven.element !== undefined);

check('lays the records out in lanes', Array.isArray(plain.props().lanes) && plain.props().lanes.length > 0, `${(plain.props().lanes || []).length} lanes`);

/*
 * **Roles are found by alias, and read by name.** `alias` is the
 * property-set's role from the manifest; `name` is the column the maker pointed
 * it at, and it is what `getValue()` takes. The fixture keeps them different so
 * a control confusing the two puts every card in the same lane.
 */
const statusColumn = fixture.columns.find((column) => column.alias === 'statusField');

check(
    'the fixture keeps alias and name different, or nothing below proves anything',
    statusColumn.alias !== statusColumn.name,
    `alias: ${statusColumn.alias}, name: ${statusColumn.name}`,
);

/*
 * **`lanes` and `cards` are separate props**, and that is the control
 * deciding rather than an accident: the lanes come from the choice column's
 * option-set metadata — which loads asynchronously and exists even where no
 * card is in them — while the cards come from the dataset. An empty lane is
 * still a drop target, so a board that derived its lanes from the cards it
 * happens to have could never accept the first card into one.
 *
 * So a card's lane is read off the card.
 */
const cardOf = (view, id) => (view.props().cards || []).find((card) => card.id === id);
const laneOf = (view, id) => (cardOf(view, id) || {}).lane;

check(
    'cards land in the lane their status column says',
    laneOf(plain, 'w1') === 1 && laneOf(plain, 'w5') === 3,
    `w1 in lane ${laneOf(plain, 'w1')}, w5 in lane ${laneOf(plain, 'w5')}`,
);

/*
 * A choice column is nullable, so a record with no status still has to land
 * somewhere rather than vanish off the board.
 */
check(
    'a record with no status is still a card, in the unassigned lane',
    cardOf(plain, 'w6') !== undefined && laneOf(plain, 'w6') === null,
    `w6 lane: ${JSON.stringify(laneOf(plain, 'w6'))}`,
);

check(
    'and the unassigned lane exists to hold it',
    (plain.props().lanes || []).some((lane) => lane.value === null),
    JSON.stringify((plain.props().lanes || []).map((lane) => lane.value)),
);

check('the lane width the maker set is passed down, with a floor', bind({ inputs: { laneWidth: 10 } }).props().laneWidth >= 160, String(bind({ inputs: { laneWidth: 10 } }).props().laneWidth));

/* ------------------------------------------------------- writable or not */

/*
 * `context.webAPI` is typed as always present and, with `required="false"` in
 * the manifest, is exactly what it is not. The component hides the move
 * affordances when it cannot write — a board that let you drag on a read-only
 * host would move the card and silently put it back.
 */
check('reports that it can write where the host allows it', plain.props().canMove === true, String(plain.props().canMove));

/*
 * Two routes, so three hosts. A record with a write half and no Web API —
 * which is what the record route buys — can still move; only a host with
 * neither is read-only.
 */
check(
    'and still where there is no Web API but the record can be written',
    bind({ webAPI: false }).props().canMove === true,
    String(bind({ webAPI: false }).props().canMove),
);

check(
    'and that it cannot where there is neither',
    bind({ webAPI: false, quirks: { editableAbsent: true } }).props().canMove === false,
    String(bind({ webAPI: false, quirks: { editableAbsent: true } }).props().canMove),
);

/*
 * **Canvas publishes `updateRecord` and refuses it.** Measured with a host
 * probe on a real canvas app, 2026-09-22: fifteen of fifteen surfaces present,
 * the callable ones throwing `Method not implemented.`
 *
 * The assertion above uses `webAPI: false` — a host this rig invents, and
 * not what canvas is. On canvas the Web API fallback answered `true`, so a
 * board whose records were not editable offered a drag that could only fail.
 *
 * **Nor does the record route move a card there.** This said the record route
 * "still works" on canvas until the 0.4.8 probe looked, 2026-10-10: a canvas
 * record has no `isEditable`, and `setValue` on a Choice stages `null` in every
 * shape tried (number, string, `{ Value }`, label) — the save then writes
 * nothing for it. A text column does write. So a canvas board offers no move
 * at all, and the docs' "read-only, in practice" is measured now.
 */
check(
    'nor on canvas, where updateRecord exists and refuses',
    bind({ host: 'canvas', quirks: { editableAbsent: true } }).props().canMove === false,
    String(bind({ host: 'canvas', quirks: { editableAbsent: true } }).props().canMove),
);

check(
    'nor on canvas with the record\'s write half, which cannot stage a choice there',
    bind({ host: 'canvas' }).props().canMove === false,
    String(bind({ host: 'canvas' }).props().canMove),
);

/*
 * The create route is `navigation.openForm`, which a canvas host withholds
 * whatever the maker set — and the maker can switch it off on a host that
 * has it.
 */
check('offers to add a card where the host has a form to open', plain.props().canCreate === true, String(plain.props().canCreate));

/*
 * **Canvas publishes `navigation.openForm` and refuses it.** Measured with a
 * host probe on a real canvas app, 2026-09-22: fifteen of fifteen platform
 * surfaces present, the callable ones throwing `Method not implemented.`
 *
 * This assertion passed for a year for the wrong reason — the rig omitted
 * `navigation` on canvas, so `formOpener` returned null without ever testing
 * the host. On a real canvas app the method exists, the guard passed, and the
 * "+" was drawn in an app with no forms at all. Reported 2026-09-22.
 *
 * The rig now publishes it and refuses, so what withholds the button is
 * `modelDrivenHost` — an answer from `getClientUrl` rather than the existence
 * of a method.
 */
check('but not on canvas, where openForm exists and refuses', bind({ host: 'canvas' }).props().canCreate === false, String(bind({ host: 'canvas' }).props().canCreate));

check('nor when the maker turned it off', bind({ inputs: { allowCreate: false } }).props().canCreate === false, String(bind({ inputs: { allowCreate: false } }).props().canCreate));

check('passes the search switch down', bind({ inputs: { showSearch: false } }).props().showSearch === false, String(bind({ inputs: { showSearch: false } }).props().showSearch));

/* ------------------------------------------------- the hub demo's two views */

/*
 * Not a decision of the control's, and here because nothing else in this
 * repository asserts anything.
 *
 * The hub's Swimlanes preset is shown over `demo/swimlanes.json`
 * (`presets[].datasetFixture`): which column a role is bound to is the
 * column's `alias` in the fixture, so that preset needs a file of its own.
 * It is `demo/records.json` with one difference — Area bound to the Swimlane
 * role — and two files holding the same nine rows drift the first time a
 * column is added to one of them. The preset would then show a board the other
 * five do not, and every check would still pass.
 */
const demoFile = (name) => JSON.parse(fs.readFileSync(path.join(root, 'demo', name), 'utf8'));
const demoRows = demoFile('records.json');
const demoArea = demoRows.columns.find((column) => column.name === 'cr123_area');

check('the demo keeps its Area column out of the Swimlane role, so five presets stay one board', demoArea !== undefined && demoArea.alias === 'cr123_area', demoArea && demoArea.alias);

if (demoArea) {
    demoArea.alias = 'swimlaneField';
}

check(
    'demo/swimlanes.json is demo/records.json with Area bound to the Swimlane role, and nothing else',
    JSON.stringify(demoFile('swimlanes.json')) === JSON.stringify(demoRows),
    'edit both, or regenerate swimlanes.json from records.json',
);

/*
 * 0.6.0: the hub's *Your order* preset is shown over `demo/ordered.json` —
 * records.json with a whole-number Board order bound to the Order role and a
 * place on every card, and nothing else, so the presets stay one board.
 */
const demoOrdered = demoFile('ordered.json');
const orderedBase = JSON.parse(JSON.stringify(demoOrdered));

orderedBase.title = demoRows.title;
orderedBase.columns = orderedBase.columns.filter((column) => column.name !== 'cr123_rank');
orderedBase.records.forEach((record) => {
    delete record.values.cr123_rank;
});
demoRows.columns.forEach((column) => {
    if (column.name === 'cr123_area') {
        column.alias = 'cr123_area';
    }
});

check(
    'demo/ordered.json is demo/records.json with a Board order bound to the Order role and a place on every card, and nothing else',
    JSON.stringify(orderedBase) === JSON.stringify(demoRows)
        && demoOrdered.columns.some((column) => column.name === 'cr123_rank' && column.alias === 'orderField' && column.dataType === 'Whole.None')
        && demoOrdered.records.every((record) => typeof record.values.cr123_rank === 'number'),
    'edit both, or regenerate ordered.json from records.json',
);

/* ------------------------------------------------------------- the move */

(async () => {
    /*
     * **The optimistic move.** The card moves before the server has agreed,
     * because a board that waits for a round trip feels broken — so the control
     * holds a pending override and repaints immediately.
     */
    const moved = bind({});

    moved.props().onMove('w1', 3);

    check('a move repaints immediately rather than waiting for the server', moved.notifications() >= 1, String(moved.notifications()));

    moved.settle();

    check(
        'putting the card in the lane it was dropped into',
        laneOf(moved, 'w1') === 3,
        `lane ${laneOf(moved, 'w1')}`,
    );

    await flush();

    /*
     * **Through the record, not the Web API.** `setValue` on the column the
     * role points at — `name`, never `alias` — then one `save()`. The Web
     * API is not touched on a record that allows the write.
     */
    const staged = moved.calls().find((call) => call.startsWith('record.setValue'));

    check(
        'and writing the new status through the record, to the column the role points at',
        Boolean(staged) && staged.includes('new_stage=3'),
        staged || 'no record.setValue',
    );

    check('then saving the record', moved.calls().some((call) => call.startsWith('record.save')), moved.calls().join(' '));

    check('and not the Web API, which this record did not need', !moved.calls().some((call) => call.startsWith('webAPI.updateRecord')), moved.calls().join(' '));

    /*
     * **And no refresh, since 0.4.1.** A refresh starts the view again at its
     * first page — measured on the form, where every card Load more had
     * brought in vanished on each move. The override holds the card until a
     * fetch agrees; the board re-asks its totals itself.
     */
    check('and no refresh — it would drop what Load more brought in', !moved.calls().some((call) => call === 'refresh'), moved.calls().join(' '));

    /*
     * **The override retires against data, not against the promise.** The
     * rig holds a committed value until `reread()`, the way the platform's
     * own repaint after a save still carried the old one (Q3), and the card
     * is then placed from the record.
     *
     * The record answers the **string** `"3"`, as a Choice does on a form. A
     * reconcile comparing it with the number it asked for never retires the
     * override, so this asserts on the control's pending set too.
     */
    moved.handle.reread();
    moved.settle();

    check(
        'after which the card is placed from the record',
        laneOf(moved, 'w1') === 3 && moved.handle.dataset.records.w1.getValue('new_stage') === '3',
        `lane ${laneOf(moved, 'w1')}, record says ${JSON.stringify(moved.handle.dataset.records.w1.getValue('new_stage'))}`,
    );

    check(
        'with no override left once the record agrees, though it answers a string',
        moved.instance.pending.size === 0,
        `${moved.instance.pending.size} pending: ${JSON.stringify([...moved.instance.pending])}`,
    );

    /*
     * **The second route.** `isEditable` answers `false` for `statuscode` on
     * a real subgrid while the column reports `OptionSet`, and a board is
     * grouped by it more often than by anything else. That record goes
     * through `webAPI.updateRecord`, and only that record.
     */
    const readOnly = bind({ quirks: { readOnlyColumns: ['new_stage'] } });

    readOnly.props().onMove('w1', 3);
    await flush();

    const viaApi = readOnly.calls().find((call) => call.startsWith('webAPI.updateRecord'));

    check(
        'a column the record refuses to edit is written through the Web API instead',
        Boolean(viaApi) && viaApi.includes('new_stage') && viaApi.includes('new_workitem'),
        viaApi || 'no updateRecord',
    );

    check('with nothing staged on the record', !readOnly.calls().some((call) => call.startsWith('record.setValue')), readOnly.calls().join(' '));

    /*
     * And a record with no write half at all — the host the typings describe
     * — takes the Web API without asking `isEditable`, which it cannot.
     */
    const bare = bind({ quirks: { editableAbsent: true } });

    bare.props().onMove('w1', 3);
    await flush();

    check('a record with no write half goes straight to the Web API', bare.calls().some((call) => call.startsWith('webAPI.updateRecord')), bare.calls().join(' '));

    /*
     * **A refused `save()` rolls back like a refused update.** Same override,
     * same message, same refresh — the route must not change what a failure
     * looks like.
     */
    const refusedSave = bind({ quirks: { saveRejects: true }, rejection: { message: 'Insufficient privileges' } });

    refusedSave.props().onMove('w1', 3);
    refusedSave.settle();
    await flush();
    refusedSave.settle();

    check('a refused save puts the card back', laneOf(refusedSave, 'w1') === 1, `lane ${laneOf(refusedSave, 'w1')}`);

    check(
        'and names the card and the reason',
        typeof refusedSave.props().moveError === 'string' && refusedSave.props().moveError.includes('Insufficient privileges'),
        String(refusedSave.props().moveError),
    );

    /*
     * **Each refusal is counted, the same card's included.** The board clears
     * its optimistic placement on this count, because a refusal changes no
     * card: the lanes after it read exactly as they did before the drop. A
     * second refusal of the card that moved last changes no output either, so
     * a form brings no render until the refresh — and the count is what that
     * refresh carries. Before 0.3.5 the card stayed in the refused lane.
     */
    check('a refusal is counted for the board', refusedSave.props().failedMoves === 1, String(refusedSave.props().failedMoves));

    refusedSave.props().onMove('w1', 3);
    refusedSave.settle();
    await flush();
    refusedSave.settle();

    check(
        'and a second refusal of the same card is counted again',
        refusedSave.props().failedMoves === 2 && laneOf(refusedSave, 'w1') === 1,
        `count ${refusedSave.props().failedMoves}, lane ${laneOf(refusedSave, 'w1')}`,
    );

    /*
     * **A refused card stops being "moving" with no render from the host.** A
     * refusal changes no output, so a model-driven form calls `updateView` for
     * the move's start and not again. Through 0.4.1 the props carried a copy
     * of the list made at that render: the card was put back, and stayed
     * greyed out as "Moving…" with its Move button disabled (measured on a
     * sub-grid, 2026-10-07, a business rule refusing the save). So these read
     * the props of the render the move's start brought, and never settle.
     */
    const stuck = bind({ quirks: { saveRejects: true }, rejection: { message: 'Resolution is required' } });

    stuck.props().onMove('w1', 3);
    stuck.settle();

    const drawn = stuck.props();

    check('a card is moving while its write is in flight', drawn.isMoving('w1') === true, String(drawn.isMoving('w1')));

    await flush();

    check(
        'and has stopped once the write is refused, in the props the form last drew with',
        drawn.isMoving('w1') === false,
        String(drawn.isMoving('w1')),
    );

    /* ----------------------------------------------------------- the create */

    /*
     * **The quick create, with the lane passed as a form parameter.** The
     * second argument to `openForm` is how a column arrives already set, and
     * the typings make it `{ [key: string]: string }` — so the option number
     * goes as a string. `createFromEntity` seeds the parent only where the
     * host names one.
     */
    const creating = bind({ contextInfo: { entityTypeName: 'account', entityId: 'parent-1', entityRecordName: 'Parent' } });

    creating.props().onCreate(2);
    await flush();

    const openedForm = creating.calls().find((call) => call.startsWith('navigation.openForm'));
    const openedWith = openedForm ? JSON.parse(openedForm.slice('navigation.openForm('.length, -1)) : null;

    check('adding a card opens the quick create form for the view\'s table', Boolean(openedWith) && openedWith.options.entityName === 'new_workitem' && openedWith.options.useQuickCreateForm === true, openedForm || 'no openForm');

    check(
        'with the lane passed as a form parameter, as a string, on the column the role points at',
        Boolean(openedWith) && openedWith.parameters && openedWith.parameters.new_stage === '2',
        JSON.stringify(openedWith && openedWith.parameters),
    );

    check(
        'and the parent seeded from contextInfo, so the card lands in this subgrid',
        Boolean(openedWith) && openedWith.options.createFromEntity && openedWith.options.createFromEntity.id === 'parent-1',
        JSON.stringify(openedWith && openedWith.options.createFromEntity),
    );

    check('a dismissed form reports nothing and fetches nothing', creating.instance.getOutputs().createdRecordId === '' && !creating.calls().some((call) => call === 'refresh'), `"${creating.instance.getOutputs().createdRecordId}" ${creating.calls().join(' ')}`);

    const noParent = bind({});

    noParent.props().onCreate(2);
    await flush();

    const openedBare = noParent.calls().find((call) => call.startsWith('navigation.openForm'));

    check('a main grid, with no parent, leaves createFromEntity out', Boolean(openedBare) && !openedBare.includes('createFromEntity'), openedBare || 'no openForm');

    const saved = bind({ openFormReturns: SAVED });
    const notifiedBefore = saved.notifications();

    saved.props().onCreate(3);
    await flush();

    check(
        'a saved form reports the new id unbraced and lower-case, like the other outputs',
        saved.instance.getOutputs().createdRecordId === '436e09a8-1f2b-4c3d-8e9f-0a1b2c3d4e5f',
        saved.instance.getOutputs().createdRecordId,
    );

    check('notifying the change and refreshing so the card appears', saved.notifications() > notifiedBefore && saved.calls().some((call) => call === 'refresh'), `${saved.notifications() - notifiedBefore} notifications; ${saved.calls().join(' ')}`);

    /*
     * **The rollback**, which is the assertion this whole file is for.
     *
     * A failed write leaves a card sitting in a lane the record is not in. The
     * control takes the override back out and says which card it was — and it
     * reads the label *before* the write, because by the time a rejection
     * arrives the record may be gone from a refreshed dataset.
     */
    // `webApiFails: true` reaches the write only on a record that cannot take
    // it itself; the record route is the one refusing above.
    const refused = bind({ webApiFails: true, quirks: { editableAbsent: true } });
    const before = laneOf(refused, 'w1');

    refused.props().onMove('w1', 3);
    refused.settle();

    check('a card moves optimistically even when the write will fail', laneOf(refused, 'w1') === 3, `lane ${laneOf(refused, 'w1')}`);

    await flush();
    refused.settle();

    check(
        'and moves back when the server refuses, rather than sitting where it never went',
        laneOf(refused, 'w1') === before,
        `back to lane ${laneOf(refused, 'w1')}, was ${before}`,
    );

    check(
        'telling the user which card it was',
        typeof refused.props().moveError === 'string' && refused.props().moveError.includes('Rewrite the import validator'),
        refused.props().moveError,
    );

    /*
     * A rejected `updateRecord` is typed as `unknown` and is not reliably an
     * `Error` — the platform rejects with its own shape. `[object Object]` at
     * the user is the failure this asserts against.
     */
    check(
        'and what went wrong, without printing [object Object]',
        typeof refused.props().moveError === 'string' && !refused.props().moveError.includes('[object Object]'),
        refused.props().moveError,
    );

    const odd = bind({ webApiFails: true, rejection: 'a bare string', quirks: { editableAbsent: true } });

    odd.props().onMove('w2', 3);
    await flush();
    odd.settle();

    check(
        'even when the rejection is not an object at all',
        typeof odd.props().moveError === 'string' && !odd.props().moveError.includes('[object Object]'),
        odd.props().moveError,
    );

    /*
     * Dropping a card back where it started is not a write. Without this the
     * board issues an update for every pick-up-and-put-down.
     */
    const nudged = bind({});
    const home = laneOf(nudged, 'w3');

    nudged.props().onMove('w3', home);
    await flush();

    // Either route. Checking the Web API alone passed while every drop back
    // home went through `record.setValue`: the record answers the string
    // "2" and the control compared it with the number 2.
    check(
        'dropping a card back where it started writes nothing, by either route',
        !nudged.calls().some((call) => call.startsWith('webAPI.updateRecord') || call.startsWith('record.setValue')),
        nudged.calls().join(' ') || 'no calls',
    );

    /*
     * The guard that stands between an absent API and a TypeError inside a
     * promise nobody is awaiting.
     */
    const unwritable = bind({ webAPI: false, quirks: { editableAbsent: true } });

    unwritable.props().onMove('w1', 3);
    await flush();

    check(
        'a host that cannot write is not asked to, by either route',
        !unwritable.calls().some((call) => call.startsWith('webAPI.updateRecord') || call.startsWith('record.')),
        unwritable.calls().join(' ') || 'no calls',
    );

    /* ------------------------------------------------------------ opening */

    const opened = bind({});

    opened.props().onOpenRecord('w1');

    check(
        'opening a card asks the platform to navigate rather than routing itself',
        opened.calls().some((call) => call.startsWith('openDatasetItem')),
        opened.calls().join(' '),
    );

    /* ---------------------------------- 0.4.1: Load more survives a move */

    /*
     * Found on the form after W1–W11: Load more twice, move a card from the
     * last page, and the board fell back to its first page. The rig now
     * resets on a refresh the way the form did, so this fails on 0.4.0.
     */
    const longBoard = bind({ pageSize: 2 });

    longBoard.props().onLoadMore();
    longBoard.settle();
    longBoard.props().onLoadMore();
    longBoard.settle();

    const loadedBefore = longBoard.handle.dataset.sortedRecordIds.length;
    const lastLoaded = longBoard.handle.dataset.sortedRecordIds[loadedBefore - 1];
    const lastLane = laneOf(longBoard, lastLoaded);
    const target = lastLane === 1 ? 3 : 1;
    const outcome = await longBoard.props().onMove(lastLoaded, target);

    longBoard.settle();

    check(
        'a move from the third page keeps all three pages on the board',
        loadedBefore === 6 && longBoard.handle.dataset.sortedRecordIds.length === 6 && (longBoard.props().cards || []).length === 6,
        `${loadedBefore} loaded, then ${longBoard.handle.dataset.sortedRecordIds.length} ids and ${(longBoard.props().cards || []).length} cards`,
    );
    check('with the card in its new lane', laneOf(longBoard, lastLoaded) === target, `${lastLoaded} in ${laneOf(longBoard, lastLoaded)}, wanted ${target}`);
    check('and the move reports that it landed', outcome && outcome.ok === true && outcome.message === null, JSON.stringify(outcome));

    /*
     * A refusal is reported the same way, with the sentence — the board puts
     * the card back from this, since a refusal changes no output and so the
     * platform brings no render.
     */
    const refusedOutcome = await bind({ webApiFails: true, rejection: { message: 'Not today.' }, quirks: { editableAbsent: true } }).props().onMove('w1', 3);

    check(
        'a refused move reports it, with the sentence to show',
        refusedOutcome && refusedOutcome.ok === false && /Not today\./.test(String(refusedOutcome.message)),
        JSON.stringify(refusedOutcome),
    );

    /* ------------------------------------------------- 0.4.0: lane totals */

    /*
     * **The server route, on a subgrid.** The rows the board loads are
     * narrowed by a relationship the control cannot see (`relationshipFilter`
     * — measured invisible, P2 in pcf-chart-view, A3 here); the aggregate is
     * the view's own FetchXML plus the parent condition the resolver found.
     * w7 is another account's: the loaded rows never hold it and the total
     * must not count it — the probe's 10-for-3.
     */
    const { contoso, elsewhere } = fixture.accounts;
    const subgrid = {
        contextInfo: { entityTypeName: 'account', entityId: contoso, entityRecordName: 'Contoso' },
        relationshipFilter: { column: 'new_account', id: contoso },
    };
    const totalled = bind(subgrid);
    const route = totalled.props().totals;

    check('a bound Lane total asks for totals', totalled.props().totalsWanted === true && totalled.props().hasValue === true);
    check('and a server route is built on a model-driven subgrid with a view', route !== null && typeof route.key === 'string', String(route && route.key));

    const answer = route ? await route.load() : null;
    const aggregateCall = totalled.calls().filter((call) => call.startsWith('webAPI.fetchXml')).pop();
    const retrieveCall = totalled.calls().filter((call) => call.startsWith('webAPI.retrieveMultipleRecords')).pop() || '';

    check(
        'the server answers per lane: lane 1 counts two and sums 1500, the blank not a zero',
        answer && answer.byLane['1'] && answer.byLane['1'].count === 2 && answer.byLane['1'].sum === 1500,
        JSON.stringify(answer && answer.byLane['1']),
    );
    check(
        'with the formatted sum the server sent',
        answer && answer.byLane['1'].label === '$1,500.00',
        JSON.stringify(answer && answer.byLane['1']),
    );
    check(
        'and the parent condition, so another account\'s card is not counted',
        answer && answer.records === 6 && answer.byLane['2'].count === 2 && answer.byLane['2'].sum === 3050,
        `${answer && answer.records} records; lane 2 ${JSON.stringify(answer && answer.byLane['2'])}`,
    );
    check(
        'the query is the view\'s, stripped, with the parent condition beside it',
        /new_account/.test(retrieveCall) && /operator='eq'/.test(retrieveCall) && !/<order/.test(retrieveCall) && !/name="new_summary"/.test(retrieveCall),
        (aggregateCall || '') + ' ' + retrieveCall.slice(0, 300),
    );
    check(
        'the card with no lane is its own blank group',
        answer && answer.byLane[''] && answer.byLane[''].count === 1 && answer.byLane[''].sum === 100,
        JSON.stringify(answer && answer.byLane['']),
    );

    /*
     * A main grid has no parent and no relationship: the view is the answer,
     * and it holds every account's work.
     */
    const mainGrid = bind({});
    const whole = await mainGrid.props().totals.load();

    check('a main grid totals the whole view, every account', whole && whole.records === 7 && whole.byLane['2'].sum === 12050, JSON.stringify(whole && whole.byLane['2']));

    /*
     * **Withheld, not guessed.** Two lookups to account, and the one the
     * subgrid really uses not in the view, so the rows cannot say which: the
     * route declines and the board totals the cards it has.
     */
    const ambiguous = {
        ...fixture,
        relationships: [
            ...fixture.relationships,
            { column: 'new_billingaccount', target: 'account', navigationProperty: 'new_billingaccount' },
        ],
        columns: fixture.columns.filter((column) => column.name !== 'new_account'),
    };
    const warned = [];
    const originalWarn = console.warn;

    console.warn = (...args) => warned.push(args.join(' '));

    const unsettledHandle = host.createHost(ambiguous, { getString: marked, pageSize: 50, ...subgrid, inputs: { ...INPUTS } });
    const unsettledView = new registration.ctor();

    unsettledView.init(unsettledHandle.context, () => undefined, {}, dom.createElement('div'));

    const unsettledRoute = host.drive(unsettledView, unsettledHandle, 10).element.props.totals;
    const unsettled = unsettledRoute ? await unsettledRoute.load() : 'no route';

    console.warn = originalWarn;

    check('an unsettled parent withholds the server route', unsettled === null, JSON.stringify(unsettled));
    check('and says which lookups it could not choose between', warned.some((line) => /new_billingaccount/.test(line) && /Parent lookup/.test(line)), warned.join(' | '));

    const named = await bind({ ...subgrid, inputs: { parentLookup: 'new_account' } }).props().totals.load();

    check('a named Parent lookup settles it', named && named.records === 6, JSON.stringify(named && named.records));

    check('canvas has no server route: the board totals its cards', bind({ host: 'canvas' }).props().totals === null);

    const bareBoard = {
        ...fixture,
        columns: fixture.columns.filter((column) => column.alias !== 'valueField'),
    };
    const bareHandle = host.createHost(bareBoard, { getString: marked, pageSize: 50, inputs: { ...INPUTS } });
    const bareInstance = new registration.ctor();

    bareInstance.init(bareHandle.context, () => undefined, {}, dom.createElement('div'));

    const bareProps = host.drive(bareInstance, bareHandle, 10).element.props;

    check(
        'no Lane total and no limits: no totals, and no query',
        bareProps.totalsWanted === false && bareProps.totals === null && !bareHandle.state.calls.some((call) => call.startsWith('webAPI.fetchXml')),
        bareHandle.state.calls.join(' '),
    );

    const limited = bind({ inputs: { laneLimits: '2=1, 1 = 3, x=4, 3=0' } }).props().limits;

    check('lane limits are parsed, a bad entry and a zero dropped', JSON.stringify(limited) === JSON.stringify({ 2: 1, 1: 3 }), JSON.stringify(limited));

    /*
     * The key moves with the board's content, so a move that lands asks
     * again — and the server, which holds a write the dataset has not
     * re-read, counts the card in its new lane.
     */
    const moving = bind(subgrid);
    const keyBefore = moving.props().totals.key;

    moving.props().onMove('w1', 2);
    await flush();
    moving.handle.reread();
    moving.settle();

    const after = await moving.props().totals.load();

    check('a landed move changes the totals key', moving.props().totals.key !== keyBefore);
    check('and the next answer counts the card in its new lane', after && after.byLane['2'].count === 3 && after.byLane['1'].count === 1, JSON.stringify(after && after.byLane));

    void elsewhere;

    /* --------------------------------------- 0.4.0: a Status Reason board */

    /*
     * **A move across states sends the state.** Measured on cll_task
     * (T4/T5): a bare statuscode from the other state is refused, the pair
     * is accepted. The rig refuses the same way, so a control that forgets
     * the pair fails here the way it would on a form.
     */
    const reasons = {
        ...fixture,
        metadata: {
            ...fixture.metadata,
            statuscode: {
                shape: 'descriptor',
                options: [
                    { value: 1, label: 'Active', state: 0 },
                    { value: 858010001, label: 'In Progress', state: 0 },
                    { value: 2, label: 'Inactive', state: 1 },
                ],
            },
            statecode: {
                shape: 'descriptor',
                options: [
                    { value: 0, label: 'Active', defaultStatus: 1 },
                    { value: 1, label: 'Inactive', defaultStatus: 2 },
                ],
            },
        },
        columns: fixture.columns.map((column) => (column.alias === 'statusField'
            ? { ...column, name: 'statuscode', displayName: 'Status Reason' }
            : column)),
        records: fixture.records.map((row) => ({
            ...row,
            values: { ...row.values, statuscode: row.values.new_stage === 3 ? 2 : 1, statecode: row.values.new_stage === 3 ? 1 : 0 },
        })),
    };
    const reasonBoard = (options) => {
        const handle = host.createHost(reasons, { getString: marked, pageSize: 50, quirks: { readOnlyColumns: ['statuscode', 'statecode'] }, ...options, inputs: { ...INPUTS } });
        const instance = new registration.ctor();

        instance.init(handle.context, () => undefined, {}, dom.createElement('div'));
        host.drive(instance, handle, 10);

        return { handle, instance, props: () => host.drive(instance, handle, 10).element.props };
    };
    const written = (handle) => handle.state.calls
        .filter((call) => call.startsWith('webAPI.updateRecord'))
        .map((call) => JSON.parse(call.slice('webAPI.updateRecord('.length, -1)).data);

    const across = reasonBoard({});

    across.props().onMove('w1', 2);
    await flush();
    await flush();

    check(
        'a Status Reason move into the other state sends the state beside it',
        JSON.stringify(written(across.handle)) === JSON.stringify([{ statecode: 1, statuscode: 2 }]),
        JSON.stringify(written(across.handle)),
    );
    check('and it lands — no refusal', across.props().moveError === null, String(across.props().moveError));

    const within = reasonBoard({});

    within.props().onMove('w1', 858010001);
    await flush();
    await flush();

    check(
        'a move within one state sends the reason alone, as T4 measured accepted',
        JSON.stringify(written(within.handle)) === JSON.stringify([{ statuscode: 858010001 }]),
        JSON.stringify(written(within.handle)),
    );

    /*
     * Without the metadata the states are unknown, the move goes bare as
     * before 0.4.0 — and the server's refusal rolls the card back.
     */
    const blind = reasonBoard({ utils: false });

    blind.props().onMove('w1', 2);
    await flush();
    await flush();
    blind.handle.reread();

    check(
        'with no metadata the move goes bare, is refused, and says so',
        JSON.stringify(written(blind.handle)) === JSON.stringify([{ statuscode: 2 }]) && typeof blind.props().moveError === 'string',
        `${JSON.stringify(written(blind.handle))} ${blind.props().moveError}`,
    );
    check('putting the card back', blind.props().cards.find((c) => c.id === 'w1').lane === 1, String(blind.props().cards.find((c) => c.id === 'w1').lane));

    const byState = {
        ...reasons,
        columns: reasons.columns.map((column) => (column.alias === 'statusField' ? { ...column, name: 'statecode', displayName: 'Status' } : column)),
    };
    const stateHandle = host.createHost(byState, { getString: marked, pageSize: 50, quirks: { readOnlyColumns: ['statuscode', 'statecode'] }, inputs: { ...INPUTS } });
    const stateInstance = new registration.ctor();

    stateInstance.init(stateHandle.context, () => undefined, {}, dom.createElement('div'));
    host.drive(stateInstance, stateHandle, 10).element.props.onMove('w1', 1);
    await flush();
    await flush();

    check(
        'a Status board sends the lane\'s default reason beside it',
        JSON.stringify(written(stateHandle)) === JSON.stringify([{ statecode: 1, statuscode: 2 }]),
        JSON.stringify(written(stateHandle)),
    );

    /* ------------------------------- 0.4.0: Status Reason transitions */

    /*
     * Measured on cll_task (T6): with enforcement on, the server refuses a
     * disallowed move only where the state changes. The board honours the
     * transitions as the form's dropdown does — by decision — so it is the
     * guard for the same-state ones the server lets through.
     */
    const withTransitions = (enforced) => ({
        ...reasons,
        enforceStateTransitions: enforced,
        metadata: {
            ...reasons.metadata,
            statuscode: {
                shape: 'descriptor',
                options: [
                    { value: 1, label: 'Active', state: 0, transitionData: [858010001, 4] },
                    { value: 858010001, label: 'In Progress', state: 0, transitionData: [1, 2, 4] },
                    { value: 2, label: 'Inactive', state: 1, transitionData: [1] },
                    { value: 4, label: 'Cancelled', state: 1, transitionData: [1] },
                ],
            },
        },
        records: reasons.records.map((row) => ({
            ...row,
            values: { ...row.values, statuscode: row.values.statecode === 1 ? 4 : 1 },
        })),
    });
    const transitionBoard = (enforced) => {
        const handle = host.createHost(withTransitions(enforced), { getString: marked, pageSize: 50, quirks: { readOnlyColumns: ['statuscode', 'statecode'] }, inputs: { ...INPUTS } });
        const instance = new registration.ctor();

        instance.init(handle.context, () => undefined, {}, dom.createElement('div'));
        host.drive(instance, handle, 10);

        return { handle, props: () => host.drive(instance, handle, 10).element.props };
    };

    const ruled = transitionBoard(true);
    const rules = await ruled.props().loadRules();

    check(
        'with enforcement on, the rules are each reason\'s next reasons',
        JSON.stringify(rules) === JSON.stringify({ 1: [858010001, 4], 858010001: [1, 2, 4], 2: [1], 4: [1] }),
        JSON.stringify(rules),
    );

    ruled.props().onMove('w1', 2);
    await flush();
    await flush();

    check(
        'a move the transitions forbid is not sent, even one the server would refuse anyway',
        written(ruled.handle).length === 0 && /resx:KanbanBoard_NotAllowed/.test(String(ruled.props().moveError)),
        `${JSON.stringify(written(ruled.handle))} ${ruled.props().moveError}`,
    );
    check('and the card goes back', ruled.props().cards.find((c) => c.id === 'w1').lane === 1, String(ruled.props().cards.find((c) => c.id === 'w1').lane));

    // w5 is Cancelled (state 1); Cancelled → Inactive stays in the state — the server would let it through.
    const sameState = transitionBoard(true);

    sameState.props().onMove('w5', 2);
    await flush();
    await flush();

    check(
        'a forbidden move within one state is refused by the board, where the server would not',
        written(sameState.handle).length === 0 && /NotAllowed/.test(String(sameState.props().moveError)),
        `${JSON.stringify(written(sameState.handle))} ${sameState.props().moveError}`,
    );

    const allowed = transitionBoard(true);

    allowed.props().onMove('w1', 4);
    await flush();
    await flush();

    check(
        'an allowed move across states is sent as the pair',
        JSON.stringify(written(allowed.handle)) === JSON.stringify([{ statecode: 1, statuscode: 4 }]) && allowed.props().moveError === null,
        `${JSON.stringify(written(allowed.handle))} ${allowed.props().moveError}`,
    );

    /*
     * Defined but not applied — measured: TransitionData filled in on every
     * reason while EnforceStateTransitions answered false, and nothing was
     * refused. The board follows the flag, not the data.
     */
    const unenforced = transitionBoard(false);
    const noRules = await unenforced.props().loadRules();

    unenforced.props().onMove('w5', 2);
    await flush();
    await flush();

    check('transitions defined but not enforced bind nothing', JSON.stringify(noRules) === '{}', JSON.stringify(noRules));
    check('and the same-state move goes through', JSON.stringify(written(unenforced.handle)) === JSON.stringify([{ statuscode: 2 }]), JSON.stringify(written(unenforced.handle)));
    check('a board over a Choice asks for no rules at all', bind({}).props().loadRules === null);

    /* --------------------------------------------------- what destroy owes */

    /*
     * **Keep this when the rest of the file changes.** It needs no knowledge of
     * what this control takes.
     */
    disposeAll();

    const timersBefore = time.pending();
    const listeners = () => Object.values(dom.document.listeners).reduce((total, list) => total + list.length, 0);
    const listenersBefore = listeners();

    bind({}).destroy();

    check('destroy() releases every timer the control took', time.pending() === timersBefore, `${timersBefore} → ${time.pending()}`);

    check('and every document-level listener', listeners() === listenersBefore, `${listenersBefore} → ${listeners()}`);

    disposeAll();


    /*
     * **Repaginating resets the page, and applying the first size does not.**
     *
     * A page size that changes *after* one has been applied recuts the result
     * set, so "page 3" stops meaning what it meant and the platform answers a
     * request for it with nothing. The first application is the other case: at
     * mount the platform is already on page one, and `reset()` is itself a
     * fetch — so resetting there buys a round trip for nothing.
     *
     * Mutating the maker's input mid-flight is the only way to reach this from
     * a suite. The property is read fresh from `options.inputs` on every pass,
     * so this models a property edited in the form designer — which is the only
     * way the size changes in this control, and why the omission went unnoticed
     * here until `pcf-data-table` found it with a rows-per-page picker.
     */
    const repaginated = bind({ inputs: { pageSize: 4 } });
    const resets = () => repaginated.calls().filter((call) => call === 'paging.reset').length;
    const resetOnMount = resets();

    repaginated.handle.options.inputs.pageSize = 9;
    repaginated.settle();

    check(
        'the first page size costs no reset, and changing it afterwards does',
        resetOnMount === 0 && resets() === 1,
        `${resetOnMount} at mount, ${resets()} after the change`,
    );

    /*
     * **A synchronous refusal has to arrive as a rejection.** Canvas publishes
     * `utils` and throws `getEntityMetadata: Method not implemented.` from the
     * call itself — measured on a real canvas app, 2026-09-21. A throw is not a
     * rejected promise: it never reaches the loader's own `.catch`, it escapes
     * the effect that calls it, and the studio replaces the whole board with
     * *Error loading control*.
     *
     * This has to **call** the loader. Rendering alone never invokes it and
     * passes against the broken control — and until this rig grew a `utils`
     * object it could not reach the code at all.
     */
    const canvasLanes = bind({ host: 'canvas' }).props().loadLanes;
    let lanesThrew = false;
    let lanesResolved = null;

    if (typeof canvasLanes === 'function') {
        try {
            lanesResolved = await canvasLanes();
        } catch {
            lanesThrew = true;
        }
    }

    check(
        'a canvas metadata refusal reaches the loader catch instead of escaping it',
        typeof canvasLanes === 'function' && !lanesThrew && Array.isArray(lanesResolved),
        typeof canvasLanes !== 'function'
            ? 'no loader built — the assertion never reached the call'
            : lanesThrew
                ? 'threw out of the call — this kills the control'
                : 'resolved to ' + lanesResolved.length + ' lane(s)',
    );

    /* ------------------------------------------------ 0.5.0: swimlanes and the sort */

    /*
     * Every shape here was measured first — SPEC.md, *The 0.4.8 probe*,
     * 2026-10-10, on a form and in a canvas app. The rig answers the way
     * those hosts did, and these assert what the board does with it.
     */
    const withSwimlane = (name, options) => bind({
        ...options,
        columns: [...fixture.columns, fixture.swimlaneColumn(name)],
    });
    const rowKeys = (view) => (view.props().rows || []).map((row) => row.key);
    const rowOfCard = (view, id) => {
        const found = (view.props().cards || []).find((card) => card.id === id);

        return found && found.row ? found.row.key : undefined;
    };
    const updates = (view) => view.calls()
        .filter((call) => call.startsWith('webAPI.updateRecord'))
        .map((call) => JSON.parse(call.slice('webAPI.updateRecord('.length, -1)).data);

    check('with no Swimlane column the board has no rows — exactly 0.4.x', plain.props().rows === null && plain.props().cards.every((card) => card.row === undefined));

    // A Choice: rows by option value, the empty row first (w4 has no risk), labelled from the option.
    const byRisk = withSwimlane('new_risk');

    check(
        'a Choice swimlane draws a row per value, the empty one first, in option order',
        JSON.stringify(rowKeys(byRisk)) === JSON.stringify([null, '1', '2', '3'])
            && byRisk.props().rows.map((row) => row.label).join('|') === 'resx:KanbanBoard_NoValue|Low|Medium|High',
        JSON.stringify(byRisk.props().rows),
    );
    check('and each card sits in its row', rowOfCard(byRisk, 'w1') === '3' && rowOfCard(byRisk, 'w4') === null, `w1 ${rowOfCard(byRisk, 'w1')}, w4 ${rowOfCard(byRisk, 'w4')}`);

    const riskOptions = await byRisk.props().loadRows();

    check(
        'and the option set adds the rows no card is in yet',
        Array.isArray(riskOptions) && riskOptions.some((row) => row.key === '4' && row.label === 'Critical') && riskOptions[0].key === null,
        JSON.stringify(riskOptions),
    );

    // In canvas a Choice arrives as a number — the same rows.
    const riskCanvas = bind({ host: 'canvas', columns: [...fixture.columns, fixture.swimlaneColumn('new_risk')] });

    check('a Choice that arrives as a number (canvas) makes the same rows', JSON.stringify(rowKeys(riskCanvas)) === JSON.stringify([null, '1', '2', '3']), JSON.stringify(rowKeys(riskCanvas)));
    check('but canvas moves nothing — no row and no lane', riskCanvas.props().canMove === false && riskCanvas.props().rowsWritable === false);

    // A Yes/No: "1"/"0" on a form, Yes first; never set is its own row, not No.
    const byUrgent = withSwimlane('new_urgent');

    check(
        'a Yes/No swimlane: a never-set row, then Urgent, then Normal',
        JSON.stringify(rowKeys(byUrgent)) === JSON.stringify([null, '1', '0'])
            && byUrgent.props().rows.slice(1).map((row) => row.label).join('|') === 'Urgent|Normal',
        JSON.stringify(byUrgent.props().rows),
    );

    // Owner: users and a team, keyed by table and id, sorted by name.
    const byOwner = withSwimlane('ownerid');
    const ops = byOwner.props().rows.find((row) => row.label === 'Ops Team');

    check(
        'an Owner swimlane: a row per user or team, by name, keyed by table and id',
        byOwner.props().rows.map((row) => row.label).join('|') === 'Jo Park|Ops Team|Sam Vaziri'
            && ops && ops.key === `team:${fixture.owners.ops.id.guid}`,
        JSON.stringify(byOwner.props().rows),
    );

    // A row move by the record: a Choice, staged and saved; no Web API.
    const riskMove = withSwimlane('new_risk');
    const high = riskMove.props().rows.find((row) => row.key === '3');

    await riskMove.props().onMove('w2', null, high);
    await flush();

    check(
        'a card dropped into another Choice row is written through the record',
        riskMove.calls().some((call) => call.startsWith('record.setValue') && call.includes('new_risk=3')) && riskMove.calls().some((call) => call.startsWith('record.save'))
            && updates(riskMove).length === 0,
        riskMove.calls().join(' '),
    );
    check('and leaves the lane alone', !riskMove.calls().some((call) => call.startsWith('record.setValue') && call.includes('new_stage=')), riskMove.calls().join(' '));

    riskMove.settle();
    check('and the card shows in its new row before the data catches up', rowOfCard(riskMove, 'w2') === '3', String(rowOfCard(riskMove, 'w2')));

    riskMove.handle.reread();
    riskMove.settle();
    check('with no row override left once the record agrees', riskMove.instance.pendingRows.size === 0 && rowOfCard(riskMove, 'w2') === '3', `${riskMove.instance.pendingRows.size} pending`);

    // A diagonal move — lane and row — through the record: two columns, one save.
    const diagonal = withSwimlane('new_risk');

    await diagonal.props().onMove('w2', 2, diagonal.props().rows.find((row) => row.key === '3'));
    await flush();

    check(
        'a move into another lane and row stages both and saves once',
        diagonal.calls().filter((call) => call.startsWith('record.setValue')).length === 2
            && diagonal.calls().filter((call) => call.startsWith('record.save')).length === 1,
        diagonal.calls().join(' '),
    );

    // …and where the lane needs the Web API, the whole move is one update.
    const diagonalApi = withSwimlane('new_risk', { quirks: { readOnlyColumns: ['new_stage'] } });

    await diagonalApi.props().onMove('w2', 2, diagonalApi.props().rows.find((row) => row.key === '3'));
    await flush();

    check(
        'and where the lane cannot go through the record, lane and row are one Web API update',
        JSON.stringify(updates(diagonalApi)) === JSON.stringify([{ new_stage: 2, new_risk: 3 }])
            && !diagonalApi.calls().some((call) => call.startsWith('record.setValue')),
        JSON.stringify(updates(diagonalApi)),
    );

    // Owner: always the Web API, as a bind read from metadata.
    const assign = withSwimlane('ownerid');
    const team = assign.props().rows.find((row) => row.label === 'Ops Team');

    await assign.props().onMove('w1', null, team);
    await flush();
    await flush();

    check(
        'a card dropped into a team\'s row is assigned through the Web API, as a bind',
        JSON.stringify(updates(assign)) === JSON.stringify([{ 'ownerid@odata.bind': `/teams(${fixture.owners.ops.id.guid})` }])
            && !assign.calls().some((call) => call.startsWith('record.setValue')),
        JSON.stringify(updates(assign)) + ' ' + assign.calls().filter((call) => call.startsWith('record')).join(' '),
    );

    assign.handle.reread();
    assign.settle();
    check('and reads back in the team\'s row', rowOfCard(assign, 'w1') === team.key, String(rowOfCard(assign, 'w1')));

    const assignDiagonal = withSwimlane('ownerid');

    await assignDiagonal.props().onMove('w1', 2, assignDiagonal.props().rows.find((row) => row.label === 'Ops Team'));
    await flush();
    await flush();

    check(
        'a move into another lane and an Owner row is one update, the lane beside the bind',
        JSON.stringify(updates(assignDiagonal)) === JSON.stringify([{ new_stage: 2, 'ownerid@odata.bind': `/teams(${fixture.owners.ops.id.guid})` }]),
        JSON.stringify(updates(assignDiagonal)),
    );

    // Owner without Assign: the rows close; a Choice board is unaffected.
    const noAssign = { hasPrivilege: (type) => type !== 5 };

    check('without Assign, Owner rows take no card', withSwimlane('ownerid', noAssign).props().rowsWritable === false);
    check('while a Choice board, under the same roles, still moves between rows', withSwimlane('new_risk', noAssign).props().rowsWritable === true);
    check('and where the roles cannot be asked, the rows are offered', withSwimlane('ownerid', { hasPrivilege: 'throws' }).props().rowsWritable === true);

    // The server's unfilled template gives way to its title.
    const refusedAssign = withSwimlane('ownerid', {
        webApiFails: true,
        rejection: {
            errorCode: 2147746457,
            message: 'Assignee {2}(Id = {3}) is missing {0} privilege on {1} entity(OTC={4}).',
            title: 'Assignee does not hold the required read privilege or access.',
        },
    });
    const assignOutcome = await refusedAssign.props().onMove('w1', null, refusedAssign.props().rows.find((row) => row.label === 'Jo Park'));

    check(
        'a refused assignment shows the title, not the unfilled template',
        assignOutcome.ok === false && /Assignee does not hold the required read privilege/.test(assignOutcome.message) && !/\{2\}/.test(assignOutcome.message),
        assignOutcome.message,
    );
    check('and the card goes back to its row', refusedAssign.instance.pendingRows.size === 0);

    // The empty row takes no card: a move into it is no write at all.
    const intoEmpty = withSwimlane('new_risk');

    await intoEmpty.props().onMove('w1', null, intoEmpty.props().rows.find((row) => row.key === null));
    await flush();
    check('the empty row is never written to', !intoEmpty.calls().some((call) => call.startsWith('record.') || call.startsWith('webAPI.updateRecord')), intoEmpty.calls().join(' '));

    // Canvas: an unset role is a nameless column, and it is unset.
    const canvasUnset = bind({
        host: 'canvas',
        unboundRoles: ['valueField'],
        columns: fixture.columns.filter((column) => column.alias !== 'valueField'),
    });

    check(
        'in canvas an unset role arrives as a nameless column — and is read as unset, so no totals',
        canvasUnset.handle.dataset.columns.some((column) => column.alias === 'valueField' && column.name === null)
            && canvasUnset.props().hasValue === false && canvasUnset.props().totalsWanted === false,
        `hasValue ${canvasUnset.props().hasValue}, totalsWanted ${canvasUnset.props().totalsWanted}`,
    );

    // The sort.
    check('the sort menu is off unless the maker turns it on', plain.props().showSort === false);

    const sortable = bind({ inputs: { showSort: true } });
    const offered = sortable.props().sortOptions.map((option) => option.name);

    check(
        'it offers the dataset\'s own columns, once each',
        offered.includes('new_summary') && offered.includes('new_stage') && new Set(offered).size === offered.length && !offered.includes('createdon'),
        offered.join(', '),
    );

    const twoOwners = withSwimlane('ownerid', { inputs: { showSort: true } }).props().sortOptions;

    check(
        'two columns that read the same are told apart, and a column the view hides is not offered',
        twoOwners.some((option) => option.label === 'Owner (ownerid)') && twoOwners.some((option) => option.label === 'Owner (new_owner)')
            && !twoOwners.some((option) => option.name === 'new_account'),
        twoOwners.map((option) => option.label).join(', '),
    );

    const canvasSort = bind({ host: 'canvas', unboundRoles: ['valueField'], inputs: { showSort: true } }).props().sortOptions.map((option) => option.name);

    check('in canvas too — no column twice and none without a name', new Set(canvasSort).size === canvasSort.length && !canvasSort.includes(null), canvasSort.join(', '));

    // Storage belongs to the host that handed out the latest context: this one, again.
    sortable.settle();

    const refreshesBefore = sortable.calls().filter((call) => call === 'refresh').length;

    sortable.props().onSort({ name: 'new_summary', direction: 1 });
    sortable.settle();

    const titles = sortable.props().cards.map((card) => card.title);

    check(
        'choosing a sort mutates dataset.sorting in place and refreshes',
        sortable.handle.dataset.sorting[0].name === 'new_summary' && sortable.handle.dataset.sorting[0].sortDirection === 1
            && sortable.calls().filter((call) => call === 'refresh').length === refreshesBefore + 1,
        JSON.stringify(sortable.handle.dataset.sorting),
    );
    check('so the cards come back in that order', titles.join('|') === titles.slice().sort((a, b) => b.localeCompare(a)).join('|'), titles.join(' | '));
    check('and the choice is kept for this table and view', sortable.calls().some((call) => call.startsWith('localStorage.setItem') && call.includes('pcfhub-kanban-sort:new_workitem:')), sortable.calls().filter((call) => call.startsWith('localStorage')).join(' '));

    // The maker's default, once — and never a column the board does not load.
    const makerSort = bind({ inputs: { sortBy: 'new_summary desc' } });
    const makerRefreshes = makerSort.calls().filter((call) => call === 'refresh').length;

    makerSort.settle();
    makerSort.settle();

    check(
        'Sort cards by applies once, from the first pass, and not again',
        makerSort.handle.dataset.sorting[0] && makerSort.handle.dataset.sorting[0].name === 'new_summary'
            && makerSort.calls().filter((call) => call === 'refresh').length === makerRefreshes && makerRefreshes === 1,
        `${makerRefreshes} refresh(es); ${JSON.stringify(makerSort.handle.dataset.sorting)}`,
    );
    check(
        'and a sort on a column the board does not load is not attempted',
        bind({ inputs: { sortBy: 'createdon desc' } }).handle.dataset.sorting.length === 0,
    );

    // A stored choice outranks the maker's — only while the menu is on.
    // One browser's storage, shared by the board and the same board opened again.
    const browserStore = {};
    const stored = bind({ storageData: browserStore, inputs: { showSort: true, sortBy: 'new_summary desc' } });

    stored.props().onSort({ name: 'new_owner', direction: 0 });

    const reopened = bind({ storageData: browserStore, inputs: { showSort: true, sortBy: 'new_summary desc' } });

    check('a user\'s stored sort outranks the maker\'s when the menu is on', reopened.handle.dataset.sorting[0] && reopened.handle.dataset.sorting[0].name === 'new_owner', JSON.stringify(reopened.handle.dataset.sorting));

    const storageRefused = bind({ storage: 'throws', inputs: { showSort: true } });

    storageRefused.props().onSort({ name: 'new_summary', direction: 0 });
    check('a browser that refuses storage still sorts', storageRefused.handle.dataset.sorting[0] && storageRefused.handle.dataset.sorting[0].name === 'new_summary');

    /* ------------------------------------------- 0.6.0: your own order */

    /*
     * The Order role bound to a whole number outside the view — as a maker
     * binds it (SPEC.md Q1: in `columns` with `order: -1`). The board starts
     * in that order and the menu's first entry is it.
     */
    const withOrder = (more) => bind({ ...more, columns: [...fixture.columns, fixture.orderColumn(), ...((more && more.extraColumns) || [])] });
    const ordered = withOrder({});

    check(
        'with an Order column the board starts in its own order: the column, ascending',
        JSON.stringify(ordered.handle.dataset.sorting) === JSON.stringify([{ name: 'new_rank', sortDirection: 0 }])
            && ordered.props().order && ordered.props().order.inOrder === true,
        JSON.stringify([ordered.handle.dataset.sorting, ordered.props().order && ordered.props().order.inOrder]),
    );
    check(
        'each card carries its place, and a card with none carries null',
        cardOf(ordered, 'w2').rank === 10 && cardOf(ordered, 'w1').rank === 20 && cardOf(ordered, 'w4').rank === null,
        JSON.stringify((ordered.props().cards || []).map((card) => [card.id, card.rank])),
    );
    check(
        'the Order column is the sort menu\'s first entry, not a column beside the others',
        ordered.props().sort === null && !ordered.props().sortOptions.some((option) => option.name === 'new_rank'),
        JSON.stringify([ordered.props().sort, ordered.props().sortOptions.map((option) => option.name)]),
    );
    check(
        'Sort cards by gives way to the order a maker bound',
        withOrder({ inputs: { sortBy: 'new_summary desc' } }).handle.dataset.sorting[0].name === 'new_rank',
    );

    const orderStore = {};
    const resorted = withOrder({ storageData: orderStore, inputs: { showSort: true } });

    resorted.props().onSort({ name: 'new_summary', direction: 0 });
    resorted.settle();
    check(
        'another sort from the menu takes the board out of its order — no places written then',
        resorted.props().order.inOrder === false && resorted.props().sort && resorted.props().sort.name === 'new_summary',
        JSON.stringify([resorted.props().order, resorted.props().sort]),
    );
    check(
        'and a user\'s stored sort outranks the order on the next load, while the menu is on',
        withOrder({ storageData: orderStore, inputs: { showSort: true } }).handle.dataset.sorting[0].name === 'new_summary',
    );
    resorted.props().onSort(null);
    resorted.settle();
    check(
        'the menu\'s first entry goes back to the order and forgets the stored sort',
        resorted.handle.dataset.sorting[0].name === 'new_rank' && resorted.props().order.inOrder === true
            && withOrder({ storageData: orderStore, inputs: { showSort: true } }).handle.dataset.sorting[0].name === 'new_rank',
        JSON.stringify(resorted.handle.dataset.sorting),
    );

    const unbound = bind({});

    check(
        'no Order column, no order: the board is 0.5.x, cards carry no place',
        unbound.props().order === null && !('rank' in cardOf(unbound, 'w1')),
        JSON.stringify(cardOf(unbound, 'w1')),
    );
    check(
        'an Order role on a column that is not a whole number is not an order',
        bind({ columns: [...fixture.columns, { ...fixture.orderColumn(), dataType: 'Decimal' }] }).props().order === null,
    );

    // The range, from the attribute definition (Q6) — and the floor and ceiling of a whole number where it is unread.
    const range = await ordered.props().order.loadRange();
    const unread = await bind({ columns: [...fixture.columns, { ...fixture.orderColumn(), name: 'new_other' }] }).props().order.loadRange();

    check(
        'the Order column\'s range comes from its definition, and 1 … 2,147,483,647 where that cannot be read',
        range.floor === -1000000 && range.ceiling === 1000000 && unread.floor === 1 && unread.ceiling === 2147483647,
        JSON.stringify([range, unread]),
    );

    /*
     * A move with a place: one write per card, lane and place together — the
     * record route here (Q4: a Choice lane and the rank in one save).
     */
    const placing = withOrder({});
    const placed = await placing.props().onMoveCards([{ id: 'w1', lane: 3, rank: 35 }]);

    await flush();

    const stagedFor = (view) => view.calls().filter((call) => call.startsWith('record.setValue'));

    check(
        'a move with a place stages the lane and the place on the record, and saves once',
        placed.ok === true && stagedFor(placing).some((call) => call.includes('new_stage=3'))
            && stagedFor(placing).some((call) => call.includes('new_rank=35'))
            && placing.calls().filter((call) => call.startsWith('record.save')).length === 1,
        placing.calls().join(' '),
    );

    placing.settle();
    check('the card shows its new place before the data has it', cardOf(placing, 'w1').rank === 35, String(cardOf(placing, 'w1').rank));
    placing.handle.reread();
    placing.settle();
    check('and keeps it once the data does', cardOf(placing, 'w1').rank === 35 && laneOf(placing, 'w1') === 3, JSON.stringify(cardOf(placing, 'w1')));

    // Where the record cannot be written, the whole move is one updateRecord (Q5: the lane and the rank together).
    const orderViaApi = withOrder({ quirks: { editableAbsent: true } });

    await orderViaApi.props().onMoveCards([{ id: 'w1', lane: 3, rank: 35 }]);
    await flush();

    const apiCalls = orderViaApi.calls().filter((call) => typeof call === 'object' || String(call).startsWith('webAPI.updateRecord'));

    check(
        'or one Web API update carrying the lane and the place',
        apiCalls.length === 1 && /new_stage/.test(JSON.stringify(apiCalls[0])) && /new_rank/.test(JSON.stringify(apiCalls[0])),
        JSON.stringify(apiCalls),
    );

    // A move of several cards: each written, the first named as the card that moved.
    const many = withOrder({});
    const both = await many.props().onMoveCards([{ id: 'w1', lane: 3, rank: 31 }, { id: 'w2', lane: 3, rank: 32 }]);

    await flush();
    check(
        'a move of several cards writes each, and names the first as the one that moved',
        both.ok === true && both.refused.length === 0 && many.instance.getOutputs().movedRecordId === 'w1'
            && many.calls().filter((call) => call.startsWith('record.save')).length === 2,
        JSON.stringify([both, many.instance.getOutputs().movedRecordId]),
    );

    // A place the server refuses: that card goes back, the others land (each settles on its own).
    const tooFar = withOrder({ quirks: { refuses: (name, value) => name === 'new_rank' && value > 1000 } });
    const partly = await tooFar.props().onMoveCards([{ id: 'w1', lane: 3, rank: 31 }, { id: 'w2', lane: 3, rank: 5000 }]);

    await flush();
    tooFar.settle();
    check(
        'a refused card goes back and is named; the rest land',
        partly.ok === false && JSON.stringify(partly.refused) === '["w2"]' && laneOf(tooFar, 'w1') === 3 && laneOf(tooFar, 'w2') === 1
            && /resx:KanbanBoard_MoveFailed Chase the missing invoices/.test(partly.message || ''),
        JSON.stringify([partly, laneOf(tooFar, 'w1'), laneOf(tooFar, 'w2')]),
    );

    /*
     * **The write-back** (Q7). The record keeps a refused value staged and
     * sends it with every later save; without the write-back the card's next
     * move is refused too — a lane move included, since 0.3.0.
     */
    check(
        'a refused save writes the card\'s own values back before it reports the refusal',
        stagedFor(tooFar).some((call) => call.includes('new_rank=5000')) && stagedFor(tooFar).some((call) => call.includes('new_rank=10')),
        stagedFor(tooFar).join(' '),
    );

    const nextMove = await tooFar.props().onMoveCards([{ id: 'w2', lane: 2 }]);

    await flush();
    check('so the card\'s next move goes through', nextMove.ok === true, JSON.stringify(nextMove));

    const laneRefused = withOrder({ quirks: { refuses: (name, value) => name === 'new_stage' && value === 3 } });
    const first = await laneRefused.props().onMove('w1', 3);
    const second = await laneRefused.props().onMoveCards([{ id: 'w1', rank: 15 }]);

    await flush();
    /*
     * A second move of the lane stages the same column and replaces what is
     * stuck, so it was never the lane itself that stayed refused: it is the
     * card's next write of another column — a row, a place — that carried the
     * refused lane with it (0.3.0–0.5.x), refused again or, once the rule
     * allowed it, written without anyone asking.
     */
    check(
        'and a refused lane no longer rides along with the card\'s next write of another column — a place, here',
        first.ok === false && second.ok === true,
        JSON.stringify([first, second, laneRefused.calls().filter((call) => String(call).startsWith('record.'))]),
    );

    // The quick create carries the new card's place beside its lane (Q9).
    const creatingOrdered = withOrder({ contextInfo: { entityTypeName: 'account', entityId: 'parent-1', entityRecordName: 'Parent' } });

    creatingOrdered.props().onCreate(1, 9);
    await flush();

    const orderedForm = creatingOrdered.calls().find((call) => call.startsWith('navigation.openForm'));
    const orderedWith = orderedForm ? JSON.parse(orderedForm.slice('navigation.openForm('.length, -1)) : null;

    check(
        'adding a card in your order passes its place, as a string, beside the lane',
        Boolean(orderedWith) && orderedWith.parameters.new_stage === '1' && orderedWith.parameters.new_rank === '9',
        JSON.stringify(orderedWith && orderedWith.parameters),
    );

    /* -------------------------------------------- 0.6.0: the selection */

    check('selecting is off unless the maker turns it on', ordered.props().selectCards === false && bind({ inputs: { selectCards: true } }).props().selectCards === true);

    const selecting = withOrder({ inputs: { selectCards: true } });

    selecting.props().onSelect(['w1', 'w2']);
    check(
        'a selection is told to the platform, which a form script can read (Q8)',
        selecting.calls().some((call) => String(call).startsWith('setSelectedRecordIds'))
            && JSON.stringify(selecting.handle.dataset.getSelectedRecordIds()) === '["w1","w2"]',
        JSON.stringify(selecting.handle.dataset.getSelectedRecordIds()),
    );

    report();
})();

function report() {
    const failed = results.filter((result) => !result.ok);

    for (const result of results) {
        const detail = result.detail ? `  — ${result.detail}` : '';

        console.log(`  ${result.ok ? 'ok  ' : 'FAIL'}  ${result.label}${detail}`);
    }

    console.log(
        failed.length > 0
            ? `\n  ${failed.length} of ${results.length} failed\n`
            : `\n  ${results.length} passed — the control's own decisions only; see SPEC.md for what a real view still has to confirm\n`,
    );

    process.exit(failed.length > 0 ? 1 : 0);
}
