-- Keep the result of the submitted destination check with the item staff review.
ALTER TABLE campaigns ADD COLUMN review_flags text[] NOT NULL DEFAULT '{}';
