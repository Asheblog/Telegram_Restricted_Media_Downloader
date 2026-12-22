import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { I18nProvider, useI18n } from '../contexts/I18nContext';
import { Drawer, Modal, StatusBadge, statusToBadge } from './ui';

function LanguageToggle() {
  const { toggleLang } = useI18n();
  return <button onClick={toggleLang}>toggle-test-language</button>;
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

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

  it('switches default status labels and dialog close labels live with the language', () => {
    render(
      <I18nProvider>
        <LanguageToggle />
        <StatusBadge status="running" />
        <Drawer open title="Drawer title" onClose={() => {}}>
          drawer body
        </Drawer>
        <Modal open title="Modal title" onClose={() => {}}>
          modal body
        </Modal>
      </I18nProvider>,
    );
    expect(screen.getByText('运行中')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '关闭' })).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'toggle-test-language' }));
    expect(screen.getByText('Running')).toBeInTheDocument();
    expect(screen.queryByText('运行中')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Close' })).toHaveLength(2);
  });
});
