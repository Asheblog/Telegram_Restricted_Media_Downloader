import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { StatusBadge, statusToBadge } from './ui';

describe('StatusBadge', () => {
  it('maps backend status values to unified badge kinds', () => {
    expect(statusToBadge('running')).toBe('running');
    expect(statusToBadge('success')).toBe('completed');
    expect(statusToBadge('pending')).toBe('queued');
    expect(statusToBadge('paused')).toBe('paused');
    expect(statusToBadge('skipped')).toBe('skipped');
    expect(statusToBadge('failure')).toBe('failed');
  });

  it('renders localized status pill consistently for failed status', () => {
    render(<StatusBadge status="failure" />);
    expect(screen.getByText('失败')).toBeInTheDocument();
  });
});
