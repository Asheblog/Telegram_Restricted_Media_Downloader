import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { I18nProvider, useI18n } from './I18nContext';

function Probe() {
  const { lang, setLang, toggleLang, t } = useI18n();
  return (
    <div>
      <span data-testid="lang">{lang}</span>
      <span data-testid="value">{t('navSettings')}</span>
      <span data-testid="fallback">{t('missing-key', 'fallback-text')}</span>
      <button onClick={toggleLang}>toggle</button>
      <button onClick={() => setLang('en')}>english</button>
    </div>
  );
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.removeAttribute('lang');
});

describe('I18nProvider', () => {
  it('switches zh/en live, persists the choice, keeps fallback contract, and updates the document language', () => {
    render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    );
    expect(screen.getByTestId('lang')).toHaveTextContent('zh');
    expect(screen.getByTestId('value')).toHaveTextContent('系统设置');
    expect(screen.getByTestId('fallback')).toHaveTextContent('fallback-text');
    expect(document.documentElement).toHaveAttribute('lang', 'zh-CN');

    fireEvent.click(screen.getByRole('button', { name: 'toggle' }));
    expect(screen.getByTestId('lang')).toHaveTextContent('en');
    expect(screen.getByTestId('value')).toHaveTextContent('Settings');
    expect(localStorage.getItem('trmd_lang_v2')).toBe('en');
    expect(document.documentElement).toHaveAttribute('lang', 'en');

    cleanup();
    render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    );
    expect(screen.getByTestId('lang')).toHaveTextContent('en');
    expect(screen.getByTestId('value')).toHaveTextContent('Settings');
    act(() => screen.getByRole('button', { name: 'english' }).click());
    expect(localStorage.getItem('language')).toBe('en');
  });
});
