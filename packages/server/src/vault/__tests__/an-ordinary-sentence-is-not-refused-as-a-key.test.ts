// The check every vault write door calls lets ordinary words about cookies and Basic fares through, and still
// refuses a real cookie header and a real Basic credential.
import { describe, it, expect } from 'vitest';
import { refuseCredentialContent, CredentialContentError } from '../store.js';

describe('an ordinary sentence is not refused as a key', () => {
  it.each([
    "Mom's favorite cookie: snickerdoodle, she bakes them every Sunday",
    'The owner prefers Basic Economy2 fares on short flights',
    'Meeting notes: authorization: basic plan was approved by the board',
  ])('saves %s', (sentence) => {
    expect(() => refuseCredentialContent(sentence)).not.toThrow();
  });

  it.each([
    'Cookie: session=abc123def456ghi789',
    'Authorization: Basic dXNlcjpwYXNzd29yZDEyMw==',
    'Basic dXNlcjpwYXNzd29yZDEyMw==',
  ])('refuses %s', (credential) => {
    expect(() => refuseCredentialContent(credential)).toThrow(CredentialContentError);
  });
});
