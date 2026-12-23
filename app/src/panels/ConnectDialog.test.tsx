// @vitest-environment jsdom
// The connect dialog's permission checklist must name the Actions access the app actually uses:
// telemetry reads, plus dispatch, re-run, cancel and enable/disable, which need Actions write.

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ConnectDialog } from './ConnectDialog';
import { useGithubStore } from '../state/github';

afterEach(() => {
  cleanup();
  useGithubStore.setState({
    login: null,
    repo: null,
    preflight: null,
    connecting: false,
    error: null,
  });
});

describe('ConnectDialog', () => {
  it('asks for Actions write for dispatch, re-run, cancel and enable/disable', () => {
    render(<ConnectDialog onClose={() => {}} />);
    expect(screen.getByText(/Dispatch, re-run, cancel and enable\/disable need Actions \(RW\)/)).toBeTruthy();
  });

  it('labels the Actions preflight row as read-write, not telemetry-only', () => {
    useGithubStore.setState({
      login: 'me',
      repo: { owner: 'bamr87', repo: 'gitorio' },
      preflight: {
        repo: { owner: 'bamr87', repo: 'gitorio' },
        contents: 'ok',
        workflows: 'ok',
        issues: 'ok',
        pullRequests: 'ok',
        actions: 'ok',
        secrets: 'ok',
        canDeploy: true,
      },
    });
    render(<ConnectDialog onClose={() => {}} />);
    expect(screen.getByText('RW — telemetry, dispatch, re-run, cancel, enable/disable')).toBeTruthy();
    expect(screen.queryByText('R — telemetry')).toBeNull();
  });
});
