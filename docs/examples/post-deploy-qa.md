QA what was just deployed to production, all of its pull requests together.

The input names the deployed `commit` and the `pullRequests` in the deploy.

1. Read each pull request (`gh pr view <number>`, `gh pr diff <number>`) and note what a person could see change.
2. Check out the deployed commit, start this repo's app, and test those changes in the browser, including where two of
   the pull requests touch the same page or data.
3. Report what you tested, what passed, and each problem with the steps that show it and the pull request it comes from.

The run fails (`failure`) if any problem would matter to a user.
