/** Redis prefix of `product.comment_rate_per_hour`'s fixed window. */
export const PRODUCT_COMMENT_RATE_PREFIX = 'product:comments';

/** The window `product.comment_rate_per_hour` counts over. */
export const PRODUCT_COMMENT_RATE_WINDOW_SECONDS = 3_600;

/** The most comments one page answers, whatever `limit` asks. */
export const PRODUCT_COMMENT_PAGE_MAX = 100;
