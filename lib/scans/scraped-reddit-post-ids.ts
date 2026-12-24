/**
 * Both `scraped_reddit_posts` identifier columns must be copied from the
 * mapper `post.id` value. `parsedId` is a different, unprefixed string and
 * must never be stored in either column.
 */
export function scrapedRedditPostIdsFromMapperId(mapperPostId: string): {
  redditItemId: string;
  redditPostId: string;
} {
  const id = mapperPostId.trim();
  if (!id) {
    throw new Error("A scraped Reddit post requires a usable mapper post.id.");
  }

  return {
    redditItemId: id,
    redditPostId: id,
  };
}
