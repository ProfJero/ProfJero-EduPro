import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { pageOf, rangeOf } from '@/lib/paging';
import { Pager } from '@/components/ui/Pager';

afterEach(cleanup);

describe('paging helpers', () => {
  it('turns a 0-based page into an inclusive row range', () => {
    expect(rangeOf(0)).toEqual([0, 24]);
    expect(rangeOf(2)).toEqual([50, 74]);
    expect(rangeOf(1, 10)).toEqual([10, 19]);
  });
  it('reads rows and the total from one response', () => {
    expect(pageOf({ data: [1, 2], error: null, count: 140 })).toEqual({ rows: [1, 2], total: 140 });
    expect(pageOf({ data: null, error: null, count: null })).toEqual({ rows: [], total: 0 });
    expect(() => pageOf({ data: null, error: { message: 'boom' }, count: null })).toThrow();
  });
});

describe('Pager', () => {
  it('is hidden when everything fits on one page', () => {
    const { container } = render(<Pager pager={{ page: 0, size: 25, total: 25, onPage: () => {} }} />);
    expect(container.innerHTML).toBe('');
  });
  it('shows the range and moves between pages', () => {
    const onPage = vi.fn();
    render(<Pager pager={{ page: 1, size: 25, total: 140, onPage }} />);
    expect(screen.getByTestId('pager-status').textContent).toBe('26–50 of 140');
    fireEvent.click(screen.getByText('Next')); expect(onPage).toHaveBeenLastCalledWith(2);
    fireEvent.click(screen.getByText('Previous')); expect(onPage).toHaveBeenLastCalledWith(0);
  });
  it('disables Next on the last page', () => {
    render(<Pager pager={{ page: 5, size: 25, total: 140, onPage: () => {} }} />);
    expect(screen.getByTestId('pager-status').textContent).toBe('126–140 of 140');
    expect((screen.getByText('Next').closest('button') as HTMLButtonElement).disabled).toBe(true);
  });
});
