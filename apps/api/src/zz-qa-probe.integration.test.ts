import { afterEach, describe, expect, it } from 'vitest';
import { closeApp } from '../test/ai-app-harness.js';
import { leaseAs, publisherMac } from '../test/kb-publish-harness.js';
import { sentFile, localHeaders } from '../test/document-uploads-harness.js';
import { member, startMedia, vaultWithUdv } from '../test/media-harness.js';

afterEach(closeApp);
const SERVER = 'qa-probe-the-vault-worker-token-0123456789';
const DOCUMENTS = '/api/v1/topics/hermetismo/documents';

async function world(env: Record<string, string> = { KB_CHAT_VAULT_WORKER_TOKEN: SERVER }) {
  const vault = await vaultWithUdv();
  const media = await startMedia({ vault, env });
  const ana = await member(media, {
    email: 'ana@example.com',
    topics: ['hermetismo'],
    features: ['search', 'media', 'media-upload'],
  });
  return { media, ana };
}

describe('QA probe KBC-198 routes', () => {
  it('server mode: route-level permissions', async () => {
    const { media, ana } = await world();
    // marking a Mac as publisher -> 409
    const list = await media.owner('GET', '/api/v1/media/transcribers');
    (await import('node:fs')).appendFileSync('/private/tmp/claude-501/-Users-diogo-dev-personal-kb-chat/7662c8a6-a1aa-4355-be96-c1031b687b12/scratchpad/out.log', ['LIST', list.statusCode, list.body].join(' ') + '\n');
    const mac = await publisherMac(media, ['transcribe']);
    const mark = await media.owner(
      'PATCH',
      `/api/v1/media/transcribers/${mac.transcriber.id}`,
      { kinds: ['transcribe', 'kb-publish'] },
    );
    (await import('node:fs')).appendFileSync('/private/tmp/claude-501/-Users-diogo-dev-personal-kb-chat/7662c8a6-a1aa-4355-be96-c1031b687b12/scratchpad/out.log', ['MARK', mark.statusCode, mark.body].join(' ') + '\n');
    const revokeServer = await media.owner('DELETE', '/api/v1/media/transcribers/server-vault');
    (await import('node:fs')).appendFileSync('/private/tmp/claude-501/-Users-diogo-dev-personal-kb-chat/7662c8a6-a1aa-4355-be96-c1031b687b12/scratchpad/out.log', ['REVOKE SERVER', revokeServer.statusCode, revokeServer.body].join(' ') + '\n');
    await sentFile(media, ana);
    const rec = await ana.call('POST', DOCUMENTS, { kind: 'url', url: 'https://www.youtube.com/watch?v=abc123' });
    (await import('node:fs')).appendFileSync('/private/tmp/claude-501/-Users-diogo-dev-personal-kb-chat/7662c8a6-a1aa-4355-be96-c1031b687b12/scratchpad/out.log', ['REC', rec.statusCode].join(' ') + '\n');
    // Mac asks doc-ingest only -> 403
    const d = await leaseAs(media, mac.token, ['doc-ingest']);
    (await import('node:fs')).appendFileSync('/private/tmp/claude-501/-Users-diogo-dev-personal-kb-chat/7662c8a6-a1aa-4355-be96-c1031b687b12/scratchpad/out.log', ['MAC doc-ingest', d.statusCode, d.body.slice(0, 200)].join(' ') + '\n');
    const kb = await leaseAs(media, mac.token, ['kb-publish']);
    (await import('node:fs')).appendFileSync('/private/tmp/claude-501/-Users-diogo-dev-personal-kb-chat/7662c8a6-a1aa-4355-be96-c1031b687b12/scratchpad/out.log', ['MAC kb-publish', kb.statusCode, kb.body.slice(0, 200)].join(' ') + '\n');
    // Mac asks link-audio -> the recording, not the PDF
    const l = await leaseAs(media, mac.token, ['transcribe', 'link-audio']);
    (await import('node:fs')).appendFileSync('/private/tmp/claude-501/-Users-diogo-dev-personal-kb-chat/7662c8a6-a1aa-4355-be96-c1031b687b12/scratchpad/out.log', ['MAC link-audio', l.statusCode, l.body.slice(0, 300)].join(' ') + '\n');
    // server: transcribe -> 403; link-audio -> 403
    const st = await leaseAs(media, SERVER, ['transcribe']);
    (await import('node:fs')).appendFileSync('/private/tmp/claude-501/-Users-diogo-dev-personal-kb-chat/7662c8a6-a1aa-4355-be96-c1031b687b12/scratchpad/out.log', ['SERVER transcribe', st.statusCode, st.body.slice(0, 200)].join(' ') + '\n');
    const sl = await leaseAs(media, SERVER, ['link-audio']);
    (await import('node:fs')).appendFileSync('/private/tmp/claude-501/-Users-diogo-dev-personal-kb-chat/7662c8a6-a1aa-4355-be96-c1031b687b12/scratchpad/out.log', ['SERVER link-audio', sl.statusCode, sl.body.slice(0, 200)].join(' ') + '\n');
    const sd = await leaseAs(media, SERVER, ['doc-ingest', 'kb-publish']);
    (await import('node:fs')).appendFileSync('/private/tmp/claude-501/-Users-diogo-dev-personal-kb-chat/7662c8a6-a1aa-4355-be96-c1031b687b12/scratchpad/out.log', ['SERVER doc-ingest', sd.statusCode, sd.body.slice(0, 300)].join(' ') + '\n');
    // a mac tries to fetch the PDF document leased by the server
    if (sd.statusCode === 200) {
      const job = sd.json<{ id: string; leaseId: string }>();
      const steal = await media.started.app.inject({
        method: 'GET',
        url: `/api/v1/media-worker/jobs/${job.id}/document?leaseId=${job.leaseId}`,
        headers: localHeaders(mac.token),
      });
      (await import('node:fs')).appendFileSync('/private/tmp/claude-501/-Users-diogo-dev-personal-kb-chat/7662c8a6-a1aa-4355-be96-c1031b687b12/scratchpad/out.log', ['MAC steals document', steal.statusCode, steal.body.slice(0, 200)].join(' ') + '\n');
    }
    // a Mac without transcribe asks link-audio
    const bare = await (await import('../test/transcription-harness.js')).pair(media, 'Mac diarize'); await media.owner('PATCH', `/api/v1/media/transcribers/${bare.transcriber.id}`, { kinds: ['diarize'] });
    const bl = await leaseAs(media, bare.token, ['link-audio']);
    (await import('node:fs')).appendFileSync('/private/tmp/claude-501/-Users-diogo-dev-personal-kb-chat/7662c8a6-a1aa-4355-be96-c1031b687b12/scratchpad/out.log', ['DIARIZE-only link-audio', bl.statusCode, bl.body.slice(0, 200)].join(' ') + '\n');
    expect(true).toBe(true);
  });

  it('Mac mode (no server token): link-audio asked by a publisher Mac', async () => {
    const { media, ana } = await world({});
    const mac = await publisherMac(media, ['transcribe', 'kb-publish']);
    const rec = await ana.call('POST', DOCUMENTS, { kind: 'url', url: 'https://www.youtube.com/watch?v=abc123' });
    (await import('node:fs')).appendFileSync('/private/tmp/claude-501/-Users-diogo-dev-personal-kb-chat/7662c8a6-a1aa-4355-be96-c1031b687b12/scratchpad/out.log', ['REC', rec.statusCode].join(' ') + '\n');
    const l = await leaseAs(media, mac.token, ['transcribe', 'link-audio', 'doc-ingest', 'kb-publish']);
    (await import('node:fs')).appendFileSync('/private/tmp/claude-501/-Users-diogo-dev-personal-kb-chat/7662c8a6-a1aa-4355-be96-c1031b687b12/scratchpad/out.log', ['MACMODE all kinds', l.statusCode, l.body.slice(0, 300)].join(' ') + '\n');
    const list = await media.owner('GET', '/api/v1/media/transcribers');
    (await import('node:fs')).appendFileSync('/private/tmp/claude-501/-Users-diogo-dev-personal-kb-chat/7662c8a6-a1aa-4355-be96-c1031b687b12/scratchpad/out.log', ['MACMODE LIST', list.body].join(' ') + '\n');
    expect(true).toBe(true);
  });

  it('rollback: server token removed after it was set', async () => {
    const first = await world();
    const mac = await publisherMac(first.media, ['transcribe']);
    const state = first.media.started.state;
    await closeApp();
    const again = await startMedia({ vault: await vaultWithUdv(), state, env: {} });
    const list = await again.owner('GET', '/api/v1/media/transcribers');
    (await import('node:fs')).appendFileSync('/private/tmp/claude-501/-Users-diogo-dev-personal-kb-chat/7662c8a6-a1aa-4355-be96-c1031b687b12/scratchpad/out.log', ['ROLLBACK LIST', list.body].join(' ') + '\n');
    const old = await leaseAs(again, SERVER, ['kb-publish']);
    (await import('node:fs')).appendFileSync('/private/tmp/claude-501/-Users-diogo-dev-personal-kb-chat/7662c8a6-a1aa-4355-be96-c1031b687b12/scratchpad/out.log', ['ROLLBACK old server token', old.statusCode].join(' ') + '\n');
    const macKinds = await leaseAs(again, mac.token, ['kb-publish']);
    (await import('node:fs')).appendFileSync('/private/tmp/claude-501/-Users-diogo-dev-personal-kb-chat/7662c8a6-a1aa-4355-be96-c1031b687b12/scratchpad/out.log', ['ROLLBACK mac kb-publish', macKinds.statusCode].join(' ') + '\n');
    expect(true).toBe(true);
  });
});
