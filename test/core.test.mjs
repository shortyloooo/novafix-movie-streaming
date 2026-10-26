import test from 'node:test';
import assert from 'node:assert/strict';
import {toVtt,byteRange,normalizeItem,httpUrl} from '../lib.mjs';

test('SRT conversion preserves Chinese and converts milliseconds and CRLF',()=>{
 const s='\uFEFF1\r\n00:00:01,250 --> 00:00:03,500\r\n你好\r\n';
 assert.equal(toVtt(s),'WEBVTT\n\n1\n00:00:01.250 --> 00:00:03.500\n你好\n');
 assert.equal(toVtt('WEBVTT\n\nhello'),'WEBVTT\n\nhello');
});
test('byte ranges support seeking, suffixes, and end clamping',()=>{
 assert.deepEqual(byteRange('bytes=3-6',10),{start:3,end:6});
 assert.deepEqual(byteRange('bytes=4-',10),{start:4,end:9});
 assert.deepEqual(byteRange('bytes=-3',10),{start:7,end:9});
 assert.deepEqual(byteRange('bytes=5-100',10),{start:5,end:9});
 for(const value of ['bytes=10-','bytes=6-3','bytes=','bytes=-0','bytes=0-1,2-3','items=0-2'])assert.throws(()=>byteRange(value,10));
 assert.throws(()=>byteRange('bytes=0-',0));
});
test('catalogue entries are stable per source and reject active URL schemes',()=>{
 const item={title:'Pilot',url:'https://example.com/pilot.mp4',type:'episode',season:1,episode:2,subtitles:[{lang:'zh',url:'https://example.com/zh.vtt'},{lang:'en',url:'javascript:alert(1)'}]};
 assert.equal(normalizeItem(item,'a').id,normalizeItem(item,'a').id);
 assert.notEqual(normalizeItem(item,'a').id,normalizeItem(item,'b').id);
 assert.equal(normalizeItem(item).subtitles.length,1);
 assert.throws(()=>normalizeItem({...item,url:'javascript:alert(1)'}));
 assert.throws(()=>normalizeItem({...item,url:'/media/../../secret'}));
 assert.equal(httpUrl('https://user:password@example.com'), '');
});
