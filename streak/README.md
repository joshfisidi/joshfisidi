# GitHub streak tiers

The profile card uses one daily [Streak Stats](https://github.com/DenverCoder1/github-readme-streak-stats#-options) response for all three numbers. Only the current count sets the tier. Progress measures the distance from this tier’s threshold to the next one. The bar is full from 730 days onward.

## Local checks

Use Node 24.21.0 and Python 3 with its standard library. No package installation or token is needed for the generator or tests. Run these commands from the repository root.

```sh
node --test streak/test/*.test.mjs
node streak/main.mjs --fixture streak/test/fixtures/dedicated.json --out /tmp/streak.svg
node streak/main.mjs --dry-run --out /tmp/streak-live.svg
```

The first two commands are offline. The third reads the public source. Dry run is the default. Output paths must end in `.svg`. Existing output must be a valid card from this generator. Each invocation prints one JSON summary. Local dry runs leave identical bytes in place.

## Calendar and failure handling

The fixed request is [daily JSON for joshfisidi in America/Toronto](https://streak-stats.demolab.com/?user=joshfisidi&type=json&mode=daily&timezone=America%2FToronto). The provider determines whether a contribution falls on a given day and keeps a run through yesterday valid during an empty morning. When comparing with the [original SVG renderer](https://streak-stats.demolab.com/?user=joshfisidi&theme=dark&hide_border=true&mode=daily&timezone=America%2FToronto), keep both parameters explicit. Omitted and explicit daily mode can use different [provider cache entries](https://github.com/DenverCoder1/github-readme-streak-stats/blob/main/src/generator.php).

The generator rejects malformed responses, all-zero histories and inconsistent counts. A decrease needs two valid readings with the same current count 60 seconds apart. All displayed values then come from the second reading. Consistent upstream delays can still affect the result. A later correction can restore the tier.

Each request has a ten-second timeout. Timeouts, HTTP 429 and server errors get at most two retries with waits of two and six seconds. A longer Retry-After takes priority up to 30 seconds. Longer delays defer the update. Other network failures, invalid responses and unconfirmed drops fail without publishing. The XML validator checks the generated card before any Git write.

## Publication and recovery

The Profile streak workflow runs at 00:17, 06:17, 12:17 and 18:17 UTC and on manual dispatch from `main`. The GitHub CLI uses the job token for the Git API. The public data request has no credentials. Only the `streak-assets` branch receives card updates, using the Actions bot identity and a single file named `streak.svg`.

1. For initial setup only, dispatch with `bootstrap` enabled while the branch is absent. Check the commit identity, file tree and anonymous raw SVG against the summary digest.
2. Dispatch with bootstrap disabled. If the counts are unchanged, verify the same commit and zero writes. Point the profile image at the public card only after verification.
3. Inspect both GitHub themes, mobile layout, the next two scheduled runs and a Toronto midnight. Check the last successful run even if the file is unchanged. Scheduling, provider caching and image proxy caching can delay visible updates.

Keep workflow failure notifications enabled. Investigate after two consecutive failures and check scheduling after prolonged repository inactivity. On a ref conflict, inspect the new head before rerunning. On a verification mismatch, inspect the published SHA and restore the last known-good asset in a new commit if necessary. Never force-update either branch. The previous card is checked against its exact v1 serialization, so preserve the v1 reader when changing the renderer.

For rollback, restore only the original hosted Streak Stats image in the profile README and disable the refresh workflow. Keep the asset branch for diagnosis. For a renderer regression, revert the generator change and republish a validated card.
