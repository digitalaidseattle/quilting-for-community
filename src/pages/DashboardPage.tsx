// material-ui

import { Button, Card, CardActions, CardHeader, Stack } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import WaiverCard from '../components/WaiverCard';

// ==============================|| DASHBOARD PAGE ||============================== //

const DashboardPage = () => (
  <Stack spacing={2}>
    <Card>
      <CardHeader title="Welcome to the Quilting for Community admin portal." />
      <CardActions>
        <Button component={RouterLink} to="/events/checkin" variant="contained">
          Event Check-in
        </Button>
      </CardActions>
    </Card>
    <WaiverCard />
  </Stack>
);

export default DashboardPage;
