# Made with gcloud before there was any OpenTofu (issue 146); adopted here.
import {
  to = module.github_deploy.google_service_account.deploy
  id = "projects/honest-onions/serviceAccounts/github-deploy@honest-onions.iam.gserviceaccount.com"
}
import {
  to = module.github_deploy.google_iam_workload_identity_pool.github
  id = "projects/honest-onions/locations/global/workloadIdentityPools/github"
}
import {
  to = module.github_deploy.google_iam_workload_identity_pool_provider.github
  id = "projects/honest-onions/locations/global/workloadIdentityPools/github/providers/honest-onions"
}
