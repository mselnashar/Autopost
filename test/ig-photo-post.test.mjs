import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { instagramJpeg,isJpeg } from '../src/ig-photo-format.js';
import { publishExtraPlatforms } from '../src/platforms.js';

globalThis.crypto ??= webcrypto;
const png = readFileSync(new URL('../src/assets/logo.png', import.meta.url));
const fixture = 'https://source.invalid/fixture.png';
const secret = 'fake-test-token';
const db = { prepare() { return { key: '', bind(key) { this.key = key; return this; }, async first() { return this.key === 'platform_instagram' ? { value: '1' } : null; }, async all() { return { results: [] }; }, async run() {} }; } };

test('PNG turns into a bounded JPEG; other formats fail closed', () => {
 const jpg = instagramJpeg(png);
 assert.ok(isJpeg(jpg));
 assert.strictEqual(instagramJpeg(jpg), jpg);
 assert.throws(() => instagramJpeg(new Uint8Array([1,2,3])));
});

test('a restriction is recorded with stage and Meta codes, with no retry or secret in results', async t => {
 const calls=[];
 const media={async put(key, bytes, opts){assert.match(key, /\.jpg$/);assert.ok(isJpeg(bytes));assert.equal(opts.httpMetadata.contentType,'image/jpeg');},async delete(key){calls.push('cleanup');}};
 const env={DB:db, MEDIA:media, PAGE_ACCESS_TOKEN:secret, IG_BUSINESS_ID:'1234567'};
 t.mock.method(globalThis,'fetch',async (url,opts) => {
  if (url===fixture) return new Response(png,{headers:{'content-type':'image/png'}});
  assert.ok(String(url).endsWith('/1234567/media'));
  assert.equal(opts.body.get('access_token'),null);
  assert.match(opts.body.get('image_url'), /\.jpg$/);
  calls.push('create');
  return Response.json({error:{message:'Restricted ' + secret, code:368,error_subcode:2207051}},{status:400});
 });
 const {results}=await publishExtraPlatforms(env,'test fixture',{url:fixture,bytes:png});
 assert.deepEqual(results.instagram,{ok:false,error:'Restricted [redacted]',phase:'create',http:400,code:368,subcode:2207051});
 assert.deepEqual(calls,['create','cleanup']);
});

test('skipped Instagram photo slot makes no Instagram request', async t => {
 t.mock.method(globalThis,'fetch',async () => assert.fail('unexpected network request'));
 const {results}=await publishExtraPlatforms({DB:db},'test fixture',{url:fixture},{skipInstagram:true});
 assert.deepEqual(results,{});
});

test('failed processing is logged before publish and is never sent to media_publish', async t => {
 const calls=[];
 const media={async put() {},async delete(){calls.push('cleanup');}};
 const env={DB:db,MEDIA:media,PAGE_ACCESS_TOKEN:secret,IG_BUSINESS_ID:'1234567'};
 t.mock.method(globalThis,'fetch',async (url) => {
  if (url===fixture) return new Response(png,{headers:{'content-type':'image/png'}});
  if (String(url).endsWith('/1234567/media')) {calls.push('create'); return Response.json({id:'9876'});}
  assert.ok(String(url).endsWith('/9876?fields=status_code'));
  calls.push('process'); return Response.json({status_code:'ERROR'});
 });
 const {results}=await publishExtraPlatforms(env,'test fixture',{url:fixture,bytes:png});
 assert.deepEqual(results.instagram,{ok:false,error:'Instagram processing status: ERROR',phase:'process',http:200,code:null,subcode:null});
 assert.deepEqual(calls,['create','process','cleanup']);
});
