/** TASK-304 · `HOME-9`'s comments on the phone, over the API's own answer for the viewer. */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import type { ProductComment } from '@jeiger/contracts';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@/lib/api/product-comments', () => ({
  productComments: jest.fn(),
  productCommentReplies: jest.fn(async () => []),
  postProductComment: jest.fn(async () => undefined),
  setProductCommentLike: jest.fn(async () => 1),
  deleteProductComment: jest.fn(async () => undefined),
  commentReportReasons: jest.fn(async () => []),
  reportProductComment: jest.fn(async () => undefined),
}));

import { CommentsSheet } from '@/components/products/CommentsSheet';
import {
  deleteProductComment,
  postProductComment,
  productCommentReplies,
  productComments,
  reportProductComment,
  setProductCommentLike,
} from '@/lib/api/product-comments';

const comment = (over: Partial<ProductComment> = {}): ProductComment =>
  ({
    id: 'c-1',
    parentId: null,
    author: { id: 'u-1', displayName: 'Mara' },
    byOwner: false,
    body: 'Does it run small?',
    status: 'visible',
    likeCount: 0,
    replyCount: 0,
    likedByViewer: false,
    canReply: true,
    canDelete: false,
    canReport: true,
    ...over,
  }) as ProductComment;

const page = (items: ProductComment[], over: object = {}) =>
  ({
    items,
    total: items.length,
    open: true,
    canComment: true,
    maxLength: 500,
    ...over,
  }) as never;

const onTotal = jest.fn();
async function draw(): Promise<void> {
  await render(
    <ThemeProvider>
      <CommentsSheet productId="p-1" onClose={jest.fn()} onTotal={onTotal} />
    </ThemeProvider>,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(productComments).mockResolvedValue(page([comment()]));
});

describe('CommentsSheet', () => {
  it('posts a comment, then reads the conversation and its count again', async () => {
    await draw();
    await waitFor(() => expect(screen.getByText('Does it run small?')).toBeOnTheScreen());
    await fireEvent.changeText(screen.getByTestId('product-comment-text'), '  Love it  ');
    await fireEvent.press(screen.getByTestId('product-comment-send'));
    await waitFor(() =>
      expect(postProductComment).toHaveBeenCalledWith('p-1', 'Love it', undefined),
    );
    await waitFor(() => expect(productComments).toHaveBeenCalledTimes(2));
    expect(onTotal).toHaveBeenLastCalledWith(1);
  });

  it('replies under the comment, and shows the replies', async () => {
    await draw();
    await waitFor(() => expect(screen.getByTestId('comment-reply-c-1')).toBeOnTheScreen());
    await fireEvent.press(screen.getByTestId('comment-reply-c-1'));
    expect(screen.getByText('Replying to Mara')).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByTestId('product-comment-text'), 'True to size');
    await fireEvent.press(screen.getByTestId('product-comment-send'));
    await waitFor(() =>
      expect(postProductComment).toHaveBeenCalledWith('p-1', 'True to size', 'c-1'),
    );
    await waitFor(() => expect(productCommentReplies).toHaveBeenCalledWith('c-1'));
  });

  it('takes a like back when it is already liked', async () => {
    jest
      .mocked(productComments)
      .mockResolvedValue(page([comment({ likedByViewer: true, likeCount: 1 })]));
    await draw();
    await waitFor(() => expect(screen.getByTestId('comment-like-c-1')).toBeOnTheScreen());
    await fireEvent.press(screen.getByTestId('comment-like-c-1'));
    await waitFor(() => expect(setProductCommentLike).toHaveBeenCalledWith('c-1', false));
  });

  it('offers Delete only on what the viewer may delete', async () => {
    jest
      .mocked(productComments)
      .mockResolvedValue(page([comment(), comment({ id: 'c-2', canDelete: true })]));
    await draw();
    await waitFor(() => expect(screen.getByTestId('comment-delete-c-2')).toBeOnTheScreen());
    expect(screen.queryByTestId('comment-delete-c-1')).toBeNull();
    await fireEvent.press(screen.getByTestId('comment-delete-c-2'));
    await waitFor(() => expect(deleteProductComment).toHaveBeenCalledWith('c-2'));
  });

  it('files a report with a note when the reasons cannot be read', async () => {
    await draw();
    await waitFor(() => expect(screen.getByTestId('comment-report-c-1')).toBeOnTheScreen());
    await fireEvent.press(screen.getByTestId('comment-report-c-1'));
    await fireEvent.changeText(screen.getByTestId('comment-report-note'), 'Spam');
    await fireEvent.press(screen.getByTestId('comment-report-send'));
    await waitFor(() => expect(reportProductComment).toHaveBeenCalledWith('c-1', 'other', 'Spam'));
  });

  it('keeps what was typed, and says why, when a comment is refused', async () => {
    jest.mocked(postProductComment).mockRejectedValueOnce(new Error('Too many comments.'));
    await draw();
    await waitFor(() => expect(screen.getByTestId('product-comment-text')).toBeOnTheScreen());
    await fireEvent.changeText(screen.getByTestId('product-comment-text'), 'Again');
    await fireEvent.press(screen.getByTestId('product-comment-send'));
    await waitFor(() => expect(screen.getByTestId('product-comments-notice')).toBeOnTheScreen());
    expect(screen.getByTestId('product-comment-text').props.value).toBe('Again');
  });

  it('has no box for somebody who may not comment', async () => {
    jest.mocked(productComments).mockResolvedValue(page([], { canComment: false }));
    await draw();
    await waitFor(() => expect(screen.getByText('Sign in to add a comment.')).toBeOnTheScreen());
    expect(screen.queryByTestId('product-comment-text')).toBeNull();
  });
});
