const { JSDOM, VirtualConsole } = require('jsdom')
const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const html = readFileSync('dist/Folio.html', 'utf8')
const wait = () => new Promise((r) => setTimeout(r, 42))

// Emulate the two IndexedDB records used by the app. This does not exercise
// browser durability or transaction scheduling.
function database(data) {
  return {
    open() {
      const request = {
        result: {
          transaction() {
            const tx = {
              objectStore: () => ({
                put(value, key) {
                  data.set(key, structuredClone(value))
                },
                get(key) {
                  const req = {}
                  queueMicrotask(() => {
                    req.result = structuredClone(data.get(key))
                    req.onsuccess()
                    tx.oncomplete?.()
                  })
                  return req
                },
              }),
              abort() {
                tx.onabort?.()
              },
            }
            return tx
          },
        },
      }
      queueMicrotask(() => request.onsuccess())
      return request
    },
  }
}
async function load(t, data = new Map(), hash = '') {
  const vc = new VirtualConsole()
  const errors = []
  vc.on('jsdomError', (e) => errors.push(String(e.detail || e)))
  vc.on('error', (e) => errors.push(String(e)))
  const { window: w } = new JSDOM(html, {
    url: 'https://folio.test/' + hash,
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(w) {
      w.structuredClone = structuredClone
      w.indexedDB = database(data)
      w.HTMLElement.prototype.scrollIntoView = () => {}
      w.HTMLElement.prototype.scrollTo = function (_x, y) {
        this.scrollTop = y
      }
      w.Range.prototype.getClientRects = () => []
      w.Range.prototype.getBoundingClientRect = () => new w.DOMRect()
      w.HTMLDialogElement.prototype.showModal = function () {
        this.open = true
      }
      w.HTMLDialogElement.prototype.close = function () {
        this.open = false
      }
    },
  })
  t.after(() => {
    w.close()
    assert.deepEqual(errors, [])
  })
  const doc = w.document,
    $ = (sel) => doc.querySelector(sel)
  const key = async (el, key, options = {}) => {
    const result = el.dispatchEvent(
      new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }),
    )
    await wait()
    return result
  }
  const type = async (el, value) => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set
    setter.call(el, value)
    el.dispatchEvent(new w.Event('input', { bubbles: true }))
    await wait()
  }
  const click = async (sel) => {
    const b = $(sel)
    assert.ok(b, sel)
    b.click()
    await wait()
  }
  await wait()
  assert.deepEqual(errors, [])
  assert.ok($('article'))
  return { w, doc, $, key, type, click, saved: () => data.get('current').data }
}
test('outline, IME, split, indentation and undo/redo', async (t) => {
  const { $, doc, key, type, saved } = await load(t)
  const n = $('#item-review textarea')
  n.focus()
  await type(n, '你好 world')
  n.setSelectionRange(2, 2)
  await key(n, 'Enter', { isComposing: true })
  assert.equal(saved().nodes.inbox.children.length, 2)
  await key(n, 'Enter')
  assert.equal(n.value, '你好')
  assert.equal(doc.activeElement.value, ' world')
  const second = doc.activeElement
  await key(second, 'Tab')
  assert.equal(saved().nodes.review.children.length, 1)
  await key(second, 'z', { ctrlKey: true })
  assert.equal(saved().nodes.review.children.length, 0)
  await key(second, 'z', { ctrlKey: true, shiftKey: true })
  assert.equal(saved().nodes.review.children.length, 1)
})
test('quick clipping restores selection, search opens the same node after reload', async (t) => {
  const store = new Map()
  const { $, doc, key, type, click, saved } = await load(t, store)
  const n = $('#item-writing textarea')
  n.focus()
  n.setSelectionRange(2, 4)
  await key(n, 'K', { metaKey: true, shiftKey: true })
  await click('.switch button:nth-child(2)')
  await type($('dialog textarea'), 'Reading\n测试内容\n\nMore')
  await click('.primary')
  assert.equal(doc.activeElement, n)
  assert.equal(n.selectionStart, 2)
  assert.equal(n.selectionEnd, 4)
  const id = saved().nodes[saved().nodes.inbox.children[0]].children[0]
  await key(n, 'k', { ctrlKey: true })
  await type($('input[type=search]'), '测试')
  await click('.results button')
  assert.equal($('.heading').value, '测试内容')
  const reload = await load(t, store, '#/' + id)
  assert.equal(reload.$('.heading').value, '测试内容')
})
test('code fence creates CodeMirror, Enter and Tab stay inside code', async (t) => {
  const { $, click, key, type, saved } = await load(t)
  await click('.addline button')
  const n = $('.row:last-child textarea')
  await type(n, '```ts')
  await key(n, 'Enter')
  const cm = $('.cm-content')
  assert.ok(cm)
  const id = saved().nodes.home.children.at(-1)
  assert.equal(saved().nodes[id].lang, 'TypeScript')
  await key(cm, 'Enter', { keyCode: 13 })
  assert.equal(saved().nodes[id].text, '\n')
  await key(cm, 'Tab', { keyCode: 9 })
  assert.equal(saved().nodes.home.children.at(-1), id)
  assert.ok(saved().nodes[id].text.length > 1)
})
test('Today edits the same item and deleted branches can be restored', async (t) => {
  const { $, click, key, saved } = await load(t)
  await click('button[title=Today]')
  await key($('#item-notes textarea'), 'Enter', { metaKey: true })
  assert.ok(saved().nodes.notes.done)
  assert.equal($('#item-notes'), null)
  await click('.crumbs button')
  await key($('#item-side textarea'), 'Backspace', { metaKey: true, shiftKey: true })
  assert.equal($('#item-side'), null)
  await click('button[title=Trash]')
  await click('.restore button')
  await click('.crumbs button')
  assert.ok($('#item-shortcuts'))
})
test('moving a collapsed branch, scoped search and a starred code hit', async (t) => {
  const { $, click, type, saved } = await load(t)
  await click('#item-engineering [title="Bullet actions"]')
  const b = [...$('.menu').children].find((x) => x.textContent === 'Move to…')
  b.click()
  await wait()
  await type($('input[type=search]'), 'Resources')
  await click('.results button')
  assert.ok(saved().nodes.resources.children.includes('engineering'))
  await click('[title=Resources]')
  await click('.find')
  await click('dialog input[type=checkbox]')
  await type($('input[type=search]'), 'new Set')
  await click('.results button')
  assert.ok($('.cm-content').textContent.includes('new Set'))
  assert.ok($('button[title="Code snippets"]'))
})
test('all code languages select without rewriting the snippet', async (t) => {
  const { $, w } = await load(t, new Map(), '#/ts')
  const code = $('.cm-content').textContent
  for (const option of $('select').options) {
    $('select').value = option.value
    $('select').dispatchEvent(new w.Event('change', { bubbles: true }))
    await wait()
    assert.equal($('.cm-content').textContent, code)
  }
})
test('a stale tab cannot overwrite newer changes', async (t) => {
  const db = new Map()
  const first = await load(t, db)
  const older = await load(t, db)
  await first.type(first.$('#item-review textarea'), 'First tab')
  await older.type(older.$('#item-review textarea'), 'Stale tab')
  assert.match(older.$('[role=alert]').textContent, /Another tab/)
  assert.equal(older.saved().nodes.review.text, 'First tab')
})
test('clicking the second #today and pressing Enter reveals that exact leaf in its parent', async (t) => {
  const { $, w, doc, click, key } = await load(t)
  $('main').scrollTop = 275
  await click('#item-shortcuts .tag')
  assert.equal($('input[type=search]').value, '#today')
  assert.match($('.results .selected').textContent, /Map out keyboard shortcuts/)
  await key($('input[type=search]'), 'Enter')
  assert.equal(w.location.hash, '#/locate/shortcuts')
  assert.equal($('.heading').value, 'Personal outliner')
  assert.equal($('.row[aria-current]').id, 'item-shortcuts')
  assert.ok($('#item-import'))
  assert.equal(doc.activeElement, $('#item-shortcuts'))
  await click('[title=Back]')
  assert.equal($('h1').textContent, 'Home')
  assert.equal($('main').scrollTop, 275)
  await click('[title=Forward]')
  assert.equal($('.row[aria-current]').id, 'item-shortcuts')
})
test('selecting another tag match resolves the chosen ID even for duplicate text', async (t) => {
  const store = new Map()
  const { $, click, type } = await load(t, store)
  for (const id of ['review', 'writing']) {
    await type($('#item-' + id + ' textarea'), '同一标题 #计划')
  }
  await click('#item-writing .tag')
  assert.match($('.results .selected').textContent, /Areas/)
  await click('.results button')
  assert.equal($('.heading').value, 'Inbox')
  assert.equal($('.row[aria-current]').id, 'item-review')
  const loaded = await load(t, store, '#/locate/review')
  assert.equal(loaded.$('.row[aria-current]').id, 'item-review')
})
test('tag search reveals a hidden completed leaf without changing visibility preferences', async (t) => {
  const { $, click, key, type, saved } = await load(t)
  const n = $('#item-review textarea')
  await type(n, 'Extra #today')
  await key(n, 'Enter', { ctrlKey: true })
  assert.equal($('#item-review'), null)
  await click('#item-notes .tag')
  await key($('input[type=search]'), 'ArrowUp')
  await key($('input[type=search]'), 'Enter')
  assert.equal($('.row[aria-current]').id, 'item-review')
  assert.equal(saved().showDone, false)
  assert.equal(saved().nodes.review.done, true)
})
