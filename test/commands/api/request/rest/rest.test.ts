/*
 * Copyright 2026, Salesforce, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import fs from 'node:fs';
import * as process from 'node:process';
import path from 'node:path';
import * as assert from 'node:assert';
import { SfError } from '@salesforce/core';
import { expect } from 'chai';
import stripAnsi from 'strip-ansi';
import { MockTestOrgData, TestContext } from '@salesforce/core/testSetup';
import { sleep } from '@salesforce/kit';
import nock = require('nock');
import { stubUx } from '@salesforce/sf-plugins-core';
import * as FormData from 'form-data';
import { getBodyContents, getHeaders, PostmanSchema, Rest } from '../../../../../src/commands/api/request/rest.js';
import { redactError } from '../../../../../src/shared/shared.js';

describe('rest', () => {
  const $$ = new TestContext();
  const testOrg = new MockTestOrgData('1234', {
    username: 'test@hub.com',
  });

  let uxStub: ReturnType<typeof stubUx>;
  const orgLimitsResponse = {
    ActiveScratchOrgs: {
      Max: 200,
      Remaining: 199,
    },
  };

  const xmlRes = `<?xml version="1.0" encoding="UTF-8"?>
<LimitsSnapshot>
	<ActiveScratchOrgs>
		<Max>200</Max>
		<Remaining>198</Remaining>
	</ActiveScratchOrgs>
</LimitsSnapshot>`;

  beforeEach(async () => {
    await $$.stubAuths(testOrg);
    uxStub = stubUx($$.SANDBOX);
  });

  afterEach(() => {
    $$.SANDBOX.restore();
  });

  it('should request org limits and default to "GET" HTTP method', async () => {
    nock(testOrg.instanceUrl).get('/services/data/v56.0/limits').reply(200, orgLimitsResponse);

    await Rest.run(['services/data/v56.0/limits', '--target-org', 'test@hub.com']);

    expect(uxStub.styledJSON.args[0][0]).to.deep.equal(orgLimitsResponse);
  });

  it("should strip leading '/'", async () => {
    nock(testOrg.instanceUrl).get('/services/data/v56.0/limits').reply(200, orgLimitsResponse);

    await Rest.run(['/services/data/v56.0/limits', '--target-org', 'test@hub.com']);

    expect(uxStub.styledJSON.args[0][0]).to.deep.equal(orgLimitsResponse);
  });

  it('should throw error for invalid header args', async () => {
    try {
      await Rest.run(['/services/data/v56.0/limits', '--target-org', 'test@hub.com', '-H', 'myInvalidHeader']);
      assert.fail('the above should throw');
    } catch (e) {
      expect((e as SfError).name).to.equal('Failed To Parse HTTP Header');
      expect((e as SfError).message).to.equal('Failed to parse HTTP header: "myInvalidHeader".');
      expect((e as SfError).actions).to.deep.equal([
        'Make sure the header is in a "key:value" format, e.g. "Accept: application/json"',
      ]);
    }
  });

  it('should redirect to file', async () => {
    nock(testOrg.instanceUrl).get('/services/data/v56.0/limits').reply(200, orgLimitsResponse);
    const writeSpy = $$.SANDBOX.stub(process.stdout, 'write');
    await Rest.run(['/services/data/v56.0/limits', '--target-org', 'test@hub.com', '--stream-to-file', 'myOutput.txt']);

    // gives it a second to resolve promises and close streams before we start asserting
    await sleep(1000);

    expect(writeSpy.args.flat().join('')).to.include('File saved to myOutput.txt' + '\n');
    expect(JSON.parse(fs.readFileSync('myOutput.txt', 'utf8'))).to.deep.equal(orgLimitsResponse);
  });

  after(() => {
    // more than a UT
    try {
      fs.rmSync(path.join(process.cwd(), 'myOutput.txt'));
    } catch (e) {
      // do nothing
    }
  });

  it('should set "Accept" HTTP header', async () => {
    const writeSpy = $$.SANDBOX.stub(process.stdout, 'write');

    nock(testOrg.instanceUrl, {
      reqheaders: {
        accept: 'application/xml',
      },
    })
      .get('/services/data/v42.0/')
      .reply(200, xmlRes);

    await Rest.run([
      '/services/data/v42.0/',
      '--method',
      'GET',
      '--header',
      'Accept: application/xml',
      '--target-org',
      'test@hub.com',
    ]);

    // https://github.com/oclif/core/blob/ff76400fb0bdfc4be0fa93056e86183b9205b323/src/command.ts#L248-L253
    expect(stripAnsi(writeSpy.args.flat().join(''))).to.include(xmlRes + '\n');
  });

  it('should validate HTTP headers are in a "key:value" format', async () => {
    try {
      await Rest.run([
        '/services/data/v56.0/limits',
        '--header',
        'Accept application/xml',
        '--target-org',
        'test@hub.com',
      ]);
    } catch (e) {
      const err = e as SfError;
      expect(err.message).to.equal('Failed to parse HTTP header: "Accept application/xml".');
      if (!err.actions || err.actions?.length === 0) {
        expect.fail('Missing action message for invalid header error.');
      }
      expect(err.actions[0]).to.equal(
        'Make sure the header is in a "key:value" format, e.g. "Accept: application/json"'
      );
    }
  });

  it('will error when mode not specified', () => {
    try {
      getBodyContents({
        raw: {
          name: 'Mr Doe',
        },
      } as unknown as PostmanSchema['body']);
      assert.fail('the above should throw an error, no mode found');
    } catch (e) {
      expect((e as SfError).message).to.equal("No 'mode' found in 'body' entry");
      expect((e as SfError).actions).to.deep.equal(['add "mode":"raw" | "formdata" to your body']);
    }
  });

  it('will validate raw content', () => {
    const result = getBodyContents({
      mode: 'raw',
      raw: "{name: 'Mr Doe'}",
    });
    expect(result).to.equal('"{name: \'Mr Doe\'}"');
  });

  it('will validate formdata content', () => {
    const result = getBodyContents({
      mode: 'formdata',
      formdata: [
        {
          key: 'info',
          type: 'text',
          value: 'myInfoHere',
        },
      ],
    });
    expect((result as FormData).getBuffer().toString()).to.include('myInfoHere');
  });

  it('should validate header format', () => {
    try {
      getHeaders([
        {
          value: 'application/xml',
        },
      ] as PostmanSchema['header']);
      assert.fail('the above should throw an error, invalid header format');
    } catch (e) {
      expect(e instanceof SfError).to.be.true;
      expect((e as SfError).message).to.equal(
        'Failed to validate header: missing key: undefined or value: application/xml'
      );
    }
  });

  it('should send a DELETE without a body when neither --body nor --file is given', async () => {
    nock(testOrg.instanceUrl).delete('/services/data/v56.0/sobjects/Account/001', '').reply(204);

    await Rest.run(['/services/data/v56.0/sobjects/Account/001', '--method', 'DELETE', '--target-org', 'test@hub.com']);

    expect(nock.isDone()).to.be.true;
  });

  it('should send a DELETE without a body when --body is empty', async () => {
    nock(testOrg.instanceUrl).delete('/services/data/v56.0/sobjects/Account/001', '').reply(204);

    await Rest.run([
      '/services/data/v56.0/sobjects/Account/001',
      '--method',
      'DELETE',
      '--body',
      '',
      '--target-org',
      'test@hub.com',
    ]);

    expect(nock.isDone()).to.be.true;
  });

  it('should not follow redirects', async () => {
    nock(testOrg.instanceUrl)
      .get('/services/data/v56.0/limites')
      .reply(301, orgLimitsResponse, {
        location: `${testOrg.instanceUrl}/services/data/v56.0/limits`,
      });

    await Rest.run(['/services/data/v56.0/limites', '--target-org', 'test@hub.com']);

    expect(uxStub.styledJSON.args[0][0]).to.deep.equal(orgLimitsResponse);
  });

  describe('token redaction on network errors', () => {
    it('should not expose access token in error when request fails', async () => {
      nock(testOrg.instanceUrl).get('/services/data/v56.0/limits').replyWithError('ECONNREFUSED');

      try {
        await Rest.run(['/services/data/v56.0/limits', '--target-org', 'test@hub.com']);
        assert.fail('should have thrown');
      } catch (e) {
        const fullError = JSON.stringify(e, Object.getOwnPropertyNames(e));
        expect(fullError).to.not.include(testOrg.accessToken);
      }
    });

    it('should not expose access token in error cause when request fails', async () => {
      nock(testOrg.instanceUrl).get('/services/data/v56.0/limits').replyWithError('connect ECONNREFUSED');

      try {
        await Rest.run(['/services/data/v56.0/limits', '--target-org', 'test@hub.com']);
        assert.fail('should have thrown');
      } catch (e) {
        const err = e as Error;
        const causeStr = JSON.stringify(err.cause, Object.getOwnPropertyNames(err.cause));
        expect(causeStr).to.not.include(testOrg.accessToken);
      }
    });
  });

  describe('redactError', () => {
    it('should redact Authorization header from error options', () => {
      const fakeToken = '00Dxx0000001gPL!FAKE_TOKEN';
      const error = new Error('request failed') as Error & { options: { headers: Record<string, string> } };
      error.options = {
        headers: {
          Authorization: `Bearer ${fakeToken}`,
          'Content-Type': 'application/json',
        },
      };

      redactError(error);

      expect(error.options.headers.Authorization).to.equal('[REDACTED]');
      expect(error.options.headers['Content-Type']).to.equal('application/json');
    });

    it('should handle case-insensitive Authorization header', () => {
      const error = new Error('request failed') as Error & { options: { headers: Record<string, string> } };
      error.options = {
        headers: {
          authorization: 'Bearer secret123',
        },
      };

      redactError(error);

      expect(error.options.headers.authorization).to.equal('[REDACTED]');
    });

    it('should redact DPoP proof header', () => {
      const error = new Error('request failed') as Error & { options: { headers: Record<string, string> } };
      error.options = {
        headers: {
          Authorization: 'DPoP secret123',
          DPoP: 'eyJhbGciOiJFUzI1NiJ9.proof.sig',
        },
      };

      redactError(error);

      expect(error.options.headers.Authorization).to.equal('[REDACTED]');
      expect(error.options.headers.DPoP).to.equal('[REDACTED]');
    });

    it('should not redact non-sensitive headers', () => {
      const error = new Error('request failed') as Error & { options: { headers: Record<string, string> } };
      error.options = {
        headers: {
          Authorization: 'Bearer secret',
          'Content-Type': 'application/json',
          Accept: 'application/xml',
        },
      };

      redactError(error);

      expect(error.options.headers.Authorization).to.equal('[REDACTED]');
      expect(error.options.headers['Content-Type']).to.equal('application/json');
      expect(error.options.headers.Accept).to.equal('application/xml');
    });

    it('should be a no-op for errors without options', () => {
      const error = new Error('plain error');
      const result = redactError(error);
      expect(result).to.equal(error);
    });

    it('should be a no-op for non-Error values', () => {
      const str = 'string error';
      expect(redactError(str)).to.equal(str);
      expect(redactError(null)).to.equal(null);
      expect(redactError(undefined)).to.equal(undefined);
    });
  });
});
