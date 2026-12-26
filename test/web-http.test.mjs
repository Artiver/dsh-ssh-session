/**
 * Tests of the HTTP rules the Web routes share: refusal shape, JSON answers,
 * unexpected failures and the bounded JSON request body.
 * @module dsh-ssh-session/test/web-http
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EditorError, MAX_BODY_BYTES, readJsonBody, refused, responder } from '../lib/web/http.js'

test('EditorError and refused carry the status and the JSON body fields', () => {
  const error = refused('invalid', 422, { problems: [{ index: 0, field: 'host', rule: 'required' }] })
  assert.ok(error instanceof EditorError)
  assert.equal(error.name, 'EditorError')
  assert.equal(error.status, 422)
  assert.equal(error.message, 'invalid')
  assert.deepEqual(error.body, { error: 'invalid', problems: [{ index: 0, field: 'host', rule: 'required' }] })
  assert.equal(new EditorError('changed', 409).body.error, 'changed')
  assert.equal(MAX_BODY_BYTES, 1_048_576)
  const direct = refused('too-large', 413)
  assert.ok(direct instanceof EditorError)
  assert.deepEqual([direct.status, direct.body], [413, { error: 'too-large' }])
})

test('responder answers an operation as uncached JSON, refusals with their status, and failures safely', async () => {
  const reported = []
  const answer = responder((error) => { reported.push(error.message) })
  const ok = await answer(async () => ({ hosts: [] }))
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('cache-control'), 'no-store')
  assert.equal(ok.headers.get('content-type').startsWith('application/json'), true)
  assert.deepEqual(await ok.json(), { hosts: [] })

  const refusal = await answer(async () => { throw refused('changed', 409) })
  assert.equal(refusal.status, 409)
  assert.equal(refusal.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await refusal.json(), { error: 'changed' })

  const boom = new Error('database exploded with secret')
  const failed = await answer(async () => { throw boom })
  assert.equal(failed.status, 500)
  assert.deepEqual(await failed.json(), { error: 'failed' })
  assert.deepEqual(reported, ['database exploded with secret'])

  // A reporter that throws (or a default one) does not turn the refusal into a rejected request.
  const brokenReporter = responder(() => { throw new Error('logger down') })
  const stillFailed = await brokenReporter(() => { throw new Error('boom') })
  assert.equal(stillFailed.status, 500)
  assert.deepEqual(await stillFailed.json(), { error: 'failed' })
  const silent = responder()
  assert.equal((await silent(() => { throw new Error('boom') })).status, 500)
})

test('readJsonBody requires a JSON object within the byte bound', async () => {
  const read = (body, headers = { 'content-type': 'application/json' }, max) => {
    const request = new Request('http://127.0.0.1/api/test', { method: 'POST', headers, body })
    return readJsonBody(request, max)
  }
  assert.deepEqual(await read('{"a":1}'), { a: 1 })
  assert.deepEqual(await read('\uFEFF{"hosts":{}}'), { hosts: {} })
  assert.deepEqual(await read('{}', { 'content-type': 'application/json; charset=utf-8' }), {})
  assert.deepEqual(await read('{}', { 'content-type': 'Application/JSON' }), {})

  for (const [body, headers, status, code] of [
    ['{}', { 'content-type': 'text/plain' }, 415, 'unsupported-media-type'],
    ['{}', {}, 415, 'unsupported-media-type'],
    ['{}', { 'content-type': 'application/json-patch+json' }, 415, 'unsupported-media-type'],
    ['not json', { 'content-type': 'application/json' }, 400, 'invalid-json'],
    ['[]', { 'content-type': 'application/json' }, 400, 'invalid-json'],
    ['null', { 'content-type': 'application/json' }, 400, 'invalid-json'],
    ['"text"', { 'content-type': 'application/json' }, 400, 'invalid-json'],
    ['5', { 'content-type': 'application/json' }, 400, 'invalid-json'],
  ]) {
    await assert.rejects(read(body, headers), (error) => {
      assert.ok(error instanceof EditorError, body)
      assert.equal(error.status, status, `${body} ${JSON.stringify(headers)}`)
      assert.deepEqual(error.body, { error: code })
      return true
    })
  }
  // The bound is on UTF-8 bytes and each route may pass its own maximum.
  await assert.rejects(read(JSON.stringify({ padding: 'x'.repeat(20) }), { 'content-type': 'application/json' }, 10), (error) => {
    assert.equal(error.status, 413)
    assert.deepEqual(error.body, { error: 'too-large' })
    return true
  })
  assert.deepEqual(await read('{"é":"€"}', { 'content-type': 'application/json' }, 15), { é: '€' })
  // A request body that cannot be read is reported as invalid JSON.
  const unreadable = {
    headers: { get: () => 'application/json' },
    text: async () => { throw new Error('connection reset') },
  }
  await assert.rejects(readJsonBody(unreadable), (error) => {
    assert.ok(error instanceof EditorError)
    assert.equal(error.status, 400)
    assert.deepEqual(error.body, { error: 'invalid-json' })
    return true
  })
})
