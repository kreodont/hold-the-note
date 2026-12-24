# Copy to config.sh (not in git) and fill in. DOMAIN is the only place where the address is set.
DOMAIN=notes.example.com
SERVER_IP=192.0.2.10
# How to reach the machine. INSTANCE and flags as for `gcloud compute ssh`.
INSTANCE=my-instance
GCLOUD_FLAGS=(--project=my-project --zone=europe-west1-b)
# Pages that must keep working after the installation, checked before and after.
NEIGHBOURS=(https://192.0.2.10/health)
