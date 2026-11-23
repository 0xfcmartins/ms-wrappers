const test = require('node:test');
const assert = require('node:assert/strict');
const {classifyWindowOpen, isExternalUrl} = require('../../src/main/teamsLinks');

test('Teams and sign-in hosts stay in the app', () => {
  for (const url of [
    'https://teams.cloud.microsoft/',
    'https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc/0',
    'https://teams.live.com/v2/',
    'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?x=1',
    'https://login.live.com/oauth20_authorize.srf',
  ]) {
    assert.equal(classifyWindowOpen(url), 'internal', url);
  }
});

test('other http(s) links open in the system browser', () => {
  for (const url of [
    'https://example.com/',
    'http://example.com/page',
    'https://contoso.sharepoint.com/sites/x/doc.docx',
    'https://outlook.office.com/mail/',
    'https://statics.teams.cdn.office.net/evergreen-assets/safelinks/1/atp-safelinks.html?url=https%3A%2F%2Fexample.com',
  ]) {
    assert.equal(classifyWindowOpen(url), 'external', url);
  }
});

test('a Teams host inside the query string does not make a URL internal', () => {
  assert.equal(classifyWindowOpen('https://evil.example/?next=https://teams.cloud.microsoft/'), 'external');
  assert.equal(classifyWindowOpen('https://teams.cloud.microsoft.evil.example/'), 'external');
  assert.equal(classifyWindowOpen('https://login.microsoftonline.com.evil.example/'), 'external');
});

test('plain-http Teams URL is not trusted in-app', () => {
  assert.equal(classifyWindowOpen('http://teams.microsoft.com/'), 'external');
});

test('about:blank is a pop-out Teams renders itself', () => {
  assert.equal(classifyWindowOpen('about:blank'), 'popup');
  assert.equal(classifyWindowOpen(''), 'popup');
});

test('non-web schemes are denied', () => {
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'msteams://teams.microsoft.com/l/chat']) {
    assert.equal(classifyWindowOpen(url), 'deny', url);
  }
  assert.equal(isExternalUrl('file:///etc/passwd'), false);
});
