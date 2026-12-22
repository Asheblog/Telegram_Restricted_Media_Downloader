import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { I18nProvider, useI18n } from '../contexts/I18nContext';
import { Drawer, Modal, Select, StatusBadge, statusToBadge } from './ui';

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

describe('Select', () => {
  it('supports compact non-full-width sizing without conflicting w-full or h-[34px] classes', () => {
    render(
      <>
        <Select aria-label="default-select">
          <option value="1">1</option>
        </Select>
        <Select aria-label="compact-select" size="sm" fullWidth={false}>
          <option value="1">1</option>
        </Select>
      </>,
    );
    const defaultSelect = screen.getByLabelText('default-select');
    expect(defaultSelect).toHaveClass('w-full', 'h-[34px]', 'text-[13px]');

    const compactSelect = screen.getByRole('combobox', { name: 'compact-select' });
    expect(compactSelect).toHaveClass('w-auto', 'h-[28px]', 'text-[12px]');
    expect(compactSelect).not.toHaveClass('w-full');
    expect(compactSelect).not.toHaveClass('h-[34px]');
    expect(compactSelect).not.toHaveClass('text-[13px]');
    expect(compactSelect).not.toHaveAttribute('size');
  });
});
