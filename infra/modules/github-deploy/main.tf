# Keyless sign-in for one GitHub repository's workflows on one ref, as a deploy service account. The module
# grants the account nothing on the project: whatever it deploys to grants that.
variable "project_id" { type = string }
variable "account_id" { type = string }
variable "pool_id" { type = string }
variable "provider_id" { type = string }
variable "github_repository_id" {
  description = "The repository's numeric id, which a rename or a re-created name can't take over."
  type        = string
}
variable "ref" {
  type    = string
  default = "refs/heads/main"
}

resource "google_service_account" "deploy" {
  project      = var.project_id
  account_id   = var.account_id
  display_name = "GitHub Actions deploy"
}

resource "google_iam_workload_identity_pool" "github" {
  project                   = var.project_id
  workload_identity_pool_id = var.pool_id
  display_name              = "GitHub Actions"
}

resource "google_iam_workload_identity_pool_provider" "github" {
  project                            = var.project_id
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = var.provider_id
  display_name                       = "${var.provider_id} main"
  attribute_mapping = {
    "google.subject"          = "assertion.sub"
    "attribute.repository_id" = "assertion.repository_id"
    "attribute.ref"           = "assertion.ref"
  }
  attribute_condition = "assertion.repository_id == '${var.github_repository_id}' && assertion.ref == '${var.ref}'"
  oidc { issuer_uri = "https://token.actions.githubusercontent.com" }
}

resource "google_service_account_iam_member" "federation" {
  service_account_id = google_service_account.deploy.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.repository_id/${var.github_repository_id}"
}

output "email" { value = google_service_account.deploy.email }
output "provider_name" { value = google_iam_workload_identity_pool_provider.github.name }
