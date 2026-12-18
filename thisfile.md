https://chatgpt.com/s/t_6b20240f9dfc81918aaf7b071777f1f9

RUN_ID=$(gh run list --workflow ci-candidate-a.yml --status completed --limit 1 --json databaseId --jq '.[0].databaseId') &&
bash scripts/run-metrics.sh "$RUN_ID"

